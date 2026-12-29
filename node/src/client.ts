import { AsyncLocalStorage } from "node:async_hooks";
import { hostname, release, type } from "node:os";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import {
  atLeast,
  BaseClient,
  type Breadcrumb,
  type CaptureContext,
  consoleCrumb,
  consoleMethods,
  cutString,
  type ExceptionValue,
  fetchSend,
  forkScope,
  keyProblem,
  type Level,
  listOf,
  type MothtrapEvent,
  type Scope,
  type Send,
  safeText,
  type User,
  withBudget,
  withOwnBudget,
} from "@mothtrap/core";
import { watchConsole, watchHttp } from "./breadcrumbs";
import { NO_SCOPE } from "./fault";
import { prepareFrames, SourceReader } from "./frames";
import { installHandlers } from "./process";
import {
  collectRequest,
  type RequestLike,
  type RequestOptions,
  requestUser,
  slimRequest,
} from "./request";
import { routeName } from "./route";
import { httpSend } from "./send";
import { type Events, findServer, makeRoom, watchRequests, watchServers } from "./server";
import { NodeTransport } from "./transport";
import type { NodeBreadcrumbOptions, NodeOptions } from "./types";
import { urlProblem } from "./url";
import { PROTOCOL_VERSION, SDK_VERSION } from "./version";

/** A scope of Node can hold the request that the code serves now. */
interface NodeScope extends Scope {
  held?: Held;
}

// The copies of a scope share this object. So the end of the response releases
// the request in all of them.
interface Held {
  request: RequestLike;
  /** True after the response. The request is then a small copy. */
  done?: true;
}

// The stream is the same in each form of an HTTP/2 request. An HTTP/1 app can
// put another object into this field, and only HTTP/2 has the header :method.
const keyOf = (request: RequestLike): object =>
  (request.headers?.[":method"] && request.stream) || request;

const GZIP_OVER_BYTES = 1024;
const BATCH_ITEMS = 50;
const BATCH_BYTES = 1024 * 1024;
const QUEUE_BYTES = 10 * 1024 * 1024;
// The characters that the scrub rules read for the data of the app in one event, for the URL and the
// headers of its request and for one breadcrumb. The capture is synchronous, so they limit its time.
const EVENT_CHARS = 200 * 1024;
const REQUEST_CHARS = 40 * 1024;
const CRUMB_CHARS = 24 * 1024;
const compress = promisify(gzip);
const START_TIME = new Date(Date.now() - process.uptime() * 1000).toISOString();

// Reads MOTHTRAP_<name>, else the old name RUSTYBAR_<name>.
function env(name: string, old: string[]): string | undefined {
  const value = process.env[`MOTHTRAP_${name}`];
  if (value) return value;
  const legacy = process.env[`RUSTYBAR_${name}`];
  if (legacy) old.push(name);
  return legacy || undefined;
}

// Reads a variable that is true or false. Another value has no effect.
function flag(name: string): boolean | undefined {
  const value = process.env[`MOTHTRAP_${name}`]?.trim().toLowerCase() ?? "";
  if (/^(1|true|yes|on)$/.test(value)) return true;
  return /^(0|false|no|off)$/.test(value) ? false : undefined;
}

// The options enabled and debug, with the values of the environment variables.
export function switches(options: NodeOptions): Pick<NodeOptions, "enabled" | "debug"> {
  return {
    enabled: options.enabled ?? flag("ENABLED") ?? true,
    debug: options.debug ?? flag("DEBUG") ?? false,
  };
}

const texts = (option: unknown): string[] => listOf(option).map(safeText);

// The options with the values of the environment variables. A JavaScript app can give a
// value with a wrong type. It has the effect of the default.
function resolve(options: NodeOptions, old: string[]): NodeOptions {
  const out = { ...options, ...switches(options) };
  const lines = out.contextLines;
  out.contextLines = typeof lines === "number" ? Math.max(0, Math.min(5, lines || 0)) : 5;
  out.inAppInclude = texts(out.inAppInclude);
  out.inAppExclude = texts(out.inAppExclude);
  out.requestHeaders = texts(out.requestHeaders);
  const url = out.url ?? env("URL", old);
  const key = out.key ?? env("KEY", old);
  const release = out.release ?? env("RELEASE", old);
  // The app can give an object URL.
  if (url) out.url = safeText(url);
  if (key) out.key = key;
  if (release) out.release = release;
  out.environment ??= env("ENVIRONMENT", old) ?? (process.env.NODE_ENV || "production");
  return out;
}

function refused(status: number, code: string): string {
  const fixes: Record<string, string> = {
    missing_key:
      "Set the key option (MOTHTRAP_KEY) to the server key of the project. A server key starts with mts_, or with rbs_ for a key from before the rename.",
    malformed_key:
      "Set the key option (MOTHTRAP_KEY) to the server key of the project. A server key starts with mts_, or with rbs_ for a key from before the rename.",
    invalid_key: "Copy the current server key from the Keys page of the project.",
    key_disabled: "Turn the key on in the Keys page, or use another key.",
    key_in_query: "Send the server key in the Authorization header.",
    server_key_in_browser:
      "The request had an Origin header. A Node app does not send it. Look for a proxy that adds it.",
    origin_not_allowed:
      "Use the server key (mts_) in Node, not a browser key with allowed origins.",
    unknown_version: "The server is older than v0.4.0. Upgrade the server.",
  };
  const fix =
    fixes[code] ??
    (status === 404
      ? "The server is older than v0.4.0, or the URL is wrong."
      : "Read the answer of the server.");
  return `The server refused the key (${status} ${code || "no code"}). The SDK sends nothing more in this process. ${fix}`;
}

// The time between two searches for a server.
const LOOK_MS = 1000;

// True after the line about the version of Node. The process gets it one time.
let told = false;

export class NodeClient extends BaseClient<NodeOptions> {
  declare readonly transport: NodeTransport;
  protected readonly platform: string = "node";
  // It exists after the first scope. See fault.ts.
  private storage: AsyncLocalStorage<NodeScope> | undefined;
  // The scope of a capture that ends before any other code runs.
  private syncScope: NodeScope | undefined;
  // The scope of each request. The current scope can be the one of another
  // request, for example in a callback of a connection pool.
  private readonly owners = new WeakMap<object, NodeScope>();
  private readonly reader = new SourceReader();
  // True after the process listened for connections.
  private serves = false;
  // True after the process accepted a connection.
  private connected = false;
  // No search for a server before this time.
  private nextLook = 0;

  constructor(options: NodeOptions) {
    const old: string[] = [];
    const resolved = resolve(options, old);
    const sdk = resolved.sdk?.name
      ? resolved.sdk
      : {
          name: "mothtrap.javascript.node",
          version: SDK_VERSION,
          packages: [{ name: "npm:@mothtrap/node", version: SDK_VERSION }],
        };
    const url = resolved.url ?? "";
    super(resolved, (log, warn) => {
      const endpoint = `${url.replace(/\/+$/, "")}/api/ingest/v1/batch`;
      const base =
        typeof resolved.fetch === "function"
          ? fetchSend(resolved.fetch, endpoint)
          : httpSend(endpoint);
      const send: Send = async (...request) => {
        const answer = await base(...request);
        this?.debug(`the server answered ${answer.status}.`);
        return answer;
      };
      return new NodeTransport({
        endpoint,
        headers: {
          Authorization: `Bearer ${resolved.key ?? ""}`,
          "Content-Type": "application/json",
          "Mothtrap-Protocol": PROTOCOL_VERSION,
          "User-Agent": `${sdk.name}/${sdk.version}`,
        },
        ...(resolved.compress === false
          ? {}
          : {
              compress: async (body: string) =>
                Buffer.byteLength(body) > GZIP_OVER_BYTES
                  ? new Uint8Array(await compress(body))
                  : undefined,
            }),
        sdk,
        timeout: atLeast(resolved.timeout, 5000),
        send,
        log,
        warn,
        batchItems: BATCH_ITEMS,
        batchBytes: BATCH_BYTES,
        maxQueue: atLeast(resolved.maxQueueSize, 100),
        maxQueueBytes: atLeast(resolved.maxQueueBytes, QUEUE_BYTES),
        outagePause: atLeast(resolved.outagePause, 60_000),
        refused,
      });
    });
    for (const name of old) {
      this.warn(
        `The SDK read RUSTYBAR_${name}. Rename it to MOTHTRAP_${name}. The old name works until Mothtrap v1.0.0.`,
      );
    }
    const badKey = keyProblem(resolved.key);
    const problem = !url || !resolved.key ? "no-config" : (badKey ?? urlProblem(url));
    if (problem) {
      this.transport.disabled = "a URL or a key that is not valid";
      this.warn(
        problem === "no-config"
          ? "The SDK has no URL or no key. It sends nothing. Set MOTHTRAP_URL and MOTHTRAP_KEY, or the url and key options."
          : (badKey ?? `${problem} The SDK sends nothing.`),
      );
    }
  }

  /** Installs the process handlers. */
  install(): void {
    if (this.transport.disabled) return;
    // 50 frames, as in a browser, make a throw 3 times slower in Node.
    this.raiseStackLimit(20);
    // The protocol permits 2 seconds at the end of a process.
    const limit = Math.min(atLeast(this.options.shutdownTimeout, 2000), 2000);
    this.transport.watchExit(limit);
    this.cleanups.push(() => this.transport.release());
    this.cleanups.push(
      () => {
        // An active storage makes each promise of the app slower on Node 20 and 22.
        this.storage?.disable();
        this.storage = undefined;
      },
      watchServers((connected) => {
        this.serves = true;
        this.connected ||= connected;
      }),
    );
    if (!NO_SCOPE) {
      this.cleanups.push(
        watchRequests((request, body, response) => {
          // The current scope can be the one of an earlier request on the same connection.
          this.scopes.enterWith(this.own(request, this.scope, body, response));
        }),
      );
    }
    this.watchBreadcrumbs();
    if (this.options.globalHandlers !== false) {
      this.cleanups.push(installHandlers(this, this.options.exitMode ?? "node", limit));
    }
  }

  private watchBreadcrumbs(): void {
    const { breadcrumbs } = this.options;
    if (breadcrumbs === false) return;
    const { console: methods, http } = Object(breadcrumbs) as NodeBreadcrumbOptions;
    this.cleanups.push(
      watchConsole(
        consoleMethods(methods),
        () => this.crumbScope(),
        (method, args, scope) =>
          withBudget(CRUMB_CHARS, () =>
            this.record(consoleCrumb(method, args, this.rule), scope, true),
          ),
      ),
    );
    if (http !== false) {
      this.cleanups.push(
        watchHttp(
          this.transport.endpoint,
          () => this.crumbScope(),
          (crumb, scope) => this.record(crumb, scope, true),
        ),
      );
    }
  }

  // The scope for an automatic breadcrumb: a request or withScope(). The scope of the
  // process is for all the jobs, so it would give the data of one job to the next one.
  private crumbScope(): NodeScope | undefined {
    return this.enabled ? this.store : undefined;
  }

  /** The last flush before the process ends: no retry, and no wait during an outage pause. */
  finish(timeoutMs: number): Promise<void> {
    return this.transport.finish(timeoutMs);
  }

  /**
   * Runs the callback in a copy of the current scope. The breadcrumbs, the
   * user, the tags and the contexts that the callback sets stay in the copy,
   * also in its async work.
   */
  withScope<T>(callback: () => T): T {
    return this.scopes.run(forkScope(this.current()), callback);
  }

  private get scopes(): AsyncLocalStorage<NodeScope> {
    this.storage ??= new AsyncLocalStorage();
    return this.storage;
  }

  private get store(): NodeScope | undefined {
    return this.syncScope ?? this.storage?.getStore();
  }

  // Makes the scope of a request, from a copy of the base.
  private own(
    request: RequestLike,
    base: NodeScope,
    body: Events,
    response: Events | undefined,
  ): NodeScope {
    const held: Held = { request };
    const scope: NodeScope = { ...forkScope(base), held };
    this.owners.set(keyOf(request), scope);
    // An event of the connection can have no scope, or the scope of another
    // request: a body that comes after the headers from Node 24, and the end of
    // a response with pipelining. So give the scope back before the listeners of the app.
    const giveBack = () => {
      if (this.store?.held !== held) this.storage?.enterWith(scope);
    };
    const { headers = {}, stream } = request;
    makeRoom(response);
    if (stream || headers["transfer-encoding"] || Number(headers["content-length"])) {
      // An HTTP/2 stream is the body and the response.
      if (body !== response) makeRoom(body);
      body.prependListener?.("end", giveBack);
    }
    response?.prependListener?.("finish", giveBack);
    // It also comes when the client stops the request.
    response?.prependListener?.("close", () => {
      giveBack();
      held.done = true;
      try {
        held.request = slimRequest(held.request, this.requestOptions());
      } catch {
        // A getter of the framework failed.
        held.request = { headers: {} };
      }
    });
    return scope;
  }

  // The scope for a request that has none. The current scope can be the one of another request.
  private base(): NodeScope {
    return this.store?.held ? this.scope : this.current();
  }

  /**
   * Runs the callback in the scope of the request. If the request has none, it
   * gets a copy of the current scope.
   */
  withRequest<T>(request: RequestLike, callback: () => T, response?: unknown): T {
    let scope = this.owners.get(keyOf(request));
    if (scope?.held) {
      // The request of a framework has more fields, for example the body.
      if (!scope.held.done) scope.held.request = request;
      if (this.store?.held === scope.held) return callback();
    } else {
      scope = this.own(request, this.base(), request as Events, response as Events | undefined);
    }
    return this.scopes.run(scope, callback);
  }

  /** Runs a synchronous capture with the data of the request. It needs no AsyncLocalStorage. */
  captureRequest(request: RequestLike, capture: () => void): void {
    const before = this.syncScope;
    const own = this.owners.get(keyOf(request)) ?? this.base();
    const scope = own.held && this.store?.held === own.held ? this.store : own;
    this.syncScope = { ...forkScope(scope), held: { request } };
    try {
      capture();
    } finally {
      this.syncScope = before;
    }
  }

  /** The request of the current scope. */
  currentRequest(): RequestLike | undefined {
    return this.current().held?.request;
  }

  override captureException(error: unknown, context?: CaptureContext): string | undefined {
    return this.tellId(withBudget(EVENT_CHARS, () => super.captureException(error, context)));
  }

  override captureMessage(
    message: string,
    level?: Level,
    context?: CaptureContext,
  ): string | undefined {
    return this.tellId(
      withBudget(EVENT_CHARS, () => super.captureMessage(message, level, context)),
    );
  }

  protected override record(crumb: Breadcrumb, scope: Scope, automatic?: boolean): void {
    withBudget(CRUMB_CHARS, () => super.record(crumb, scope, automatic));
  }

  override setUser(user: User | null): void {
    if (user && !this.owned()) return;
    super.setUser(user);
    // Outside of a request, null must not hide the user of the next requests.
    const scope = this.current();
    if (!user && !scope.held) scope.user = undefined;
  }

  override addBreadcrumb(breadcrumb: Breadcrumb): void {
    if (this.owned()) super.addBreadcrumb(breadcrumb);
  }

  override setExtra(key: string, value: unknown): void {
    if (this.owned()) super.setExtra(key, value);
  }

  override setFingerprint(fingerprint: string[] | null): void {
    if (!fingerprint || this.owned()) super.setFingerprint(fingerprint);
  }

  override setTransaction(name: string | null): void {
    if (!name || this.owned()) super.setTransaction(name);
  }

  override setTag(key: string, value: string): void {
    if (this.owned(true)) super.setTag(key, value);
  }

  override setTags(tags: Record<string, string>): void {
    if (this.owned(true)) super.setTags(tags);
  }

  override setContext(name: string, context: Record<string, unknown> | null): void {
    if (!context || this.owned(true)) super.setContext(name, context);
  }

  // In a server, the global scope goes into the events of all the requests. So
  // it does not take the data of one request. Tags and contexts can also be the
  // data of the process. With no automatic scope, the global scope takes them
  // only until the first connection.
  private owned(shared = false): boolean {
    if (this.store) return true;
    const serves = this.isServer();
    if (shared ? !NO_SCOPE || !this.connected : !serves) return true;
    this.tell();
    return false;
  }

  private isServer(): boolean {
    const time = performance.now();
    if (!this.connected && (!this.serves || NO_SCOPE) && time >= this.nextLook) {
      this.nextLook = time + LOOK_MS;
      const found = findServer();
      this.serves ||= found.serves;
      this.connected = found.connected;
    }
    return this.serves;
  }

  // The console gets each text one time, and the line about the version one time in the process.
  private tell(): void {
    if (!NO_SCOPE) {
      this.warn(
        "The SDK ignored the data of a request or a job, for example a user or a breadcrumb. This process is a server, and the code has no scope, so the data can go into the events of other requests. Run the code in withScope().",
      );
    } else if (!told) {
      told = true;
      this.warn(
        `The SDK ignored data, or sent an event with no request, because the code has no scope. ${NO_SCOPE}, or use requestHandler() or wrapRequestHandler(). For a job, a timer or a WebSocket message, use withScope().`,
      );
    }
  }

  protected override current(): NodeScope {
    return this.store ?? this.scope;
  }

  // The route of the request, when the app set no name.
  protected override transaction(scope: NodeScope): string | undefined {
    return scope.transaction ?? (scope.held && routeName(scope.held.request));
  }

  protected override prepare(exceptions: ExceptionValue[]): void {
    const { projectRoot } = this.options;
    prepareFrames(
      exceptions,
      {
        projectRoot: typeof projectRoot === "string" ? projectRoot : process.cwd(),
        contextLines: this.options.contextLines!,
        // The SDK can raise the limit of the app. This does not raise the cost of an error.
        contextFrames: this.raised === Error.stackTraceLimit ? 10 : Error.stackTraceLimit,
        inAppInclude: this.options.inAppInclude!,
        inAppExclude: this.options.inAppExclude!,
        scrub: this.options.scrub !== false,
      },
      this.reader,
    );
  }

  protected contexts(): Record<string, Record<string, unknown>> {
    return {
      runtime: { name: "node", version: process.versions.node },
      os: { name: type(), version: release() },
      app: { start_time: START_TIME, memory_bytes: process.memoryUsage.rss() },
    };
  }

  /** The request goes into the event in extend(), with the client address and the trace. */
  protected request(): undefined {
    return undefined;
  }

  protected override extend(event: MothtrapEvent, scope: Scope): void {
    const options = this.options;
    const name = options.serverName === undefined ? hostname() : options.serverName;
    if (name) event.server_name = cutString(safeText(name), 256);
    const req = (scope as NodeScope).held?.request;
    if (!req) {
      // The app uses no wrapper, so the event of a request has no request data.
      if (NO_SCOPE && this.connected && !this.storage) this.tell();
      return;
    }
    const transaction = routeName(req);
    // A client of the app writes the request, so it never uses the budget of the data of the app.
    const collected = withOwnBudget(REQUEST_CHARS, () =>
      collectRequest(req, this.requestOptions(), transaction ?? event.transaction),
    );
    event.request = collected.request;
    if (transaction) event.transaction ??= cutString(transaction, 200);
    if (options.sendUserIp !== false && collected.ip && !event.user?.ip_address) {
      event.user = { ...event.user, ip_address: collected.ip };
    }
    if (collected.trace) event.trace = collected.trace;
  }

  private requestOptions(): RequestOptions {
    const options = this.options;
    return {
      requestBody: options.requestBody ?? "never",
      requestHeaders: options.requestHeaders ?? [],
      sendUserEmail: options.sendUserEmail,
      sendUserName: options.sendUserName,
      rule: this.rule,
    };
  }

  private toldUser = false;

  /** The user that the app or its framework put on the request, for example req.user of Express. */
  protected override foundUser(scope: NodeScope): User | undefined {
    const user = scope.held && requestUser(scope.held.request, this.options);
    if (user && user.id === undefined && !this.toldUser) {
      this.toldUser = true;
      this.debug(
        "req.user has no plain id that the SDK can send. Call setUser({ id: String(req.user.id) }).",
      );
    }
    return user;
  }

  private tellId(id: string | undefined): string | undefined {
    if (id) this.debug(`the SDK captured the event ${id}.`);
    return id;
  }
}
