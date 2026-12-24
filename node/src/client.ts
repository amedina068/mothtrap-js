import { AsyncLocalStorage } from "node:async_hooks";
import type { EventEmitter } from "node:events";
import { hostname, release, type } from "node:os";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import {
  atLeast,
  BaseClient,
  type Breadcrumb,
  type CaptureContext,
  cutString,
  type ExceptionValue,
  fetchSend,
  forkScope,
  keyProblem,
  type Level,
  type MothtrapEvent,
  type Scope,
  type Send,
  type User,
} from "@mothtrap/core";
import { UPDATE } from "./fault";
import { prepareFrames, SourceReader } from "./frames";
import { installHandlers } from "./process";
import { collectRequest, type RequestLike } from "./request";
import { httpSend } from "./send";
import { hasConnection, isServer, watchRequests } from "./server";
import { NodeTransport } from "./transport";
import type { NodeOptions } from "./types";
import { urlProblem } from "./url";
import { PROTOCOL_VERSION, SDK_VERSION } from "./version";

/** A scope of Node can hold the request that the code serves now. */
interface NodeScope extends Scope {
  request?: RequestLike;
}

const GZIP_OVER_BYTES = 1024;
const BATCH_ITEMS = 50;
const BATCH_BYTES = 1024 * 1024;
const QUEUE_BYTES = 10 * 1024 * 1024;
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

// The options with the values of the environment variables.
function resolve(options: NodeOptions, old: string[]): NodeOptions {
  const out = { ...options };
  const url = out.url ?? env("URL", old);
  const key = out.key ?? env("KEY", old);
  const release = out.release ?? env("RELEASE", old);
  if (url) out.url = url;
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

// True after the line about the fault of Node. The process gets it one time.
let told = false;

export class NodeClient extends BaseClient<NodeOptions> {
  declare readonly transport: NodeTransport;
  protected readonly platform: string = "node";
  // It exists after the first scope. See fault.ts.
  private storage: AsyncLocalStorage<NodeScope> | undefined;
  // The scope of a capture that ends before any other code runs.
  private syncScope: NodeScope | undefined;
  private readonly reader = new SourceReader();
  // True after the process got a request or listened for connections.
  private serves = false;
  // True after the process accepted a connection.
  private connected = false;

  constructor(options: NodeOptions) {
    const old: string[] = [];
    const resolved = resolve(options, old);
    const sdk = resolved.sdk ?? {
      name: "mothtrap.javascript.node",
      version: SDK_VERSION,
      packages: [{ name: "npm:@mothtrap/node", version: SDK_VERSION }],
    };
    const url = resolved.url ?? "";
    super(resolved, (log, warn) => {
      const endpoint = `${url.replace(/\/+$/, "")}/api/ingest/v1/batch`;
      const base = resolved.fetch ? fetchSend(resolved.fetch, endpoint) : httpSend(endpoint);
      const send: Send = resolved.debug
        ? async (...request) => {
            const answer = await base(...request);
            console.debug(`[mothtrap] debug: the server answered ${answer.status}.`);
            return answer;
          }
        : base;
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
      this.transport.disabled = true;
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
    // The protocol permits 2 seconds at the end of a process.
    const limit = Math.min(atLeast(this.options.shutdownTimeout, 2000), 2000);
    this.transport.watchExit(limit);
    this.cleanups.push(() => this.transport.release());
    if (!UPDATE) this.cleanups.push(watchRequests((request, body) => this.enter(request, body)));
    if (this.options.globalHandlers !== false) {
      this.cleanups.push(installHandlers(this, this.options.exitMode ?? "node", limit));
    }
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
    return this.scopes.run(forkScope(this.current() as NodeScope), callback);
  }

  private get scopes(): AsyncLocalStorage<NodeScope> {
    this.storage ??= new AsyncLocalStorage();
    return this.storage;
  }

  private get store(): NodeScope | undefined {
    return this.syncScope ?? this.storage?.getStore();
  }

  // Gives the request a copy of the global scope. The current scope can be the
  // one of an earlier request on the same connection.
  private enter(request: RequestLike, body: EventEmitter): void {
    this.serves = true;
    const scope: NodeScope = { ...forkScope(this.scope), request };
    this.scopes.enterWith(scope);
    this.giveBack(scope, body);
  }

  // A body that comes after the headers can have the async context of the
  // connection, for example from Node 24. So give the scope back at the end of
  // the body, before the listeners of the app.
  private giveBack(scope: NodeScope, body: Partial<EventEmitter>): void {
    const { headers = {}, stream } = scope.request as RequestLike;
    if (!stream && !headers["transfer-encoding"] && !Number(headers["content-length"])) return;
    body.prependListener?.("end", () => {
      if (this.store?.request !== scope.request) this.scopes.enterWith(scope);
    });
  }

  /**
   * Runs the callback in a copy of the current scope that holds the request.
   * If the current scope is the scope of this request, it makes no copy.
   */
  withRequest<T>(request: RequestLike, callback: () => T): T {
    let scope = this.store;
    const own = scope?.request;
    if (scope && own && (own === request || (own.stream && own.stream === request.stream))) {
      // The request of a framework has more fields, for example the body.
      scope.request = request;
      return callback();
    }
    scope = { ...forkScope(this.current() as NodeScope), request };
    this.giveBack(scope, request as Partial<EventEmitter>);
    return this.scopes.run(scope, callback);
  }

  /** Runs a synchronous capture with the data of the request. It needs no AsyncLocalStorage. */
  captureRequest(request: RequestLike, capture: () => void): void {
    const before = this.syncScope;
    if (this.currentRequest() !== request) {
      this.syncScope = { ...forkScope(this.current() as NodeScope), request };
    }
    try {
      capture();
    } finally {
      this.syncScope = before;
    }
  }

  /** The request of the current scope. */
  currentRequest(): RequestLike | undefined {
    return (this.current() as NodeScope).request;
  }

  override captureException(error: unknown, context?: CaptureContext): string | undefined {
    return this.debug(() => super.captureException(error, context));
  }

  override captureMessage(
    message: string,
    level?: Level,
    context?: CaptureContext,
  ): string | undefined {
    return this.debug(() => super.captureMessage(message, level, context));
  }

  override setUser(user: User | null): void {
    if (!user || this.owned()) super.setUser(user);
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
  // data of the process. On the versions of Node in fault.ts, the requests have
  // no scope, so the global scope takes them only until a call finds a connection.
  private owned(shared = false): boolean {
    if (this.store) return true;
    this.serves ||= isServer();
    if (!this.serves) return true;
    if (shared) {
      this.connected ||= UPDATE !== undefined && hasConnection();
      if (!this.connected) return true;
    }
    if (!UPDATE) {
      // The console gets each text one time.
      this.warn(
        "The SDK ignored the data of a request or a job, for example a user or a breadcrumb. This process is a server, and the code has no scope, so the data can go into the events of other requests. Run the code in withScope().",
      );
    } else if (!told) {
      told = true;
      this.warn(
        `Node ${process.versions.node} has a fault (CVE-2025-59466) that can stop the app when each request has its own scope. So the SDK makes no automatic scope. It ignores the user, the breadcrumbs and the other data that code with no scope sets. Update Node to ${UPDATE} or later, or use requestHandler(), wrapRequestHandler() or withScope().`,
      );
    }
    return false;
  }

  protected override current(): Scope {
    return this.store ?? this.scope;
  }

  protected override prepare(exceptions: ExceptionValue[]): void {
    prepareFrames(
      exceptions,
      {
        projectRoot: this.options.projectRoot ?? process.cwd(),
        contextLines: Math.max(0, Math.min(5, this.options.contextLines ?? 5)),
        inAppInclude: this.options.inAppInclude ?? [],
        inAppExclude: this.options.inAppExclude ?? [],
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
    if (name) event.server_name = cutString(name, 256);
    const req = (scope as NodeScope).request;
    if (!req) {
      // The event of a request can have no request data. Tell why, one time.
      if (UPDATE && !this.storage) this.owned();
      return;
    }
    const collected = collectRequest(req, {
      requestBody: options.requestBody ?? "never",
      requestHeaders: options.requestHeaders ?? [],
      sendUserIp: options.sendUserIp === true,
      scrub: options.scrub !== false,
    });
    event.request = collected.request;
    if (options.sendUserIp && collected.ip && !event.user?.ip_address) {
      event.user = { ...event.user, ip_address: collected.ip };
    }
    if (collected.trace) event.trace = collected.trace;
  }

  /** A server SDK knows the client address of the request, so the server does not infer it. */
  protected override inferIp(): boolean {
    return false;
  }

  private debug(capture: () => string | undefined): string | undefined {
    const { transport } = this;
    const before = transport.dropped + transport.overflow;
    const id = capture();
    if (this.options.debug) {
      // The transport counts only the events that it refuses.
      const refused = transport.dropped + transport.overflow > before;
      const cause = !this.enabled
        ? "the client is off or closed"
        : refused
          ? transport.refusal
          : "ignoreErrors, sampleRate, beforeSend, or an error object that the SDK got before";
      console.debug(
        id
          ? `[mothtrap] debug: the SDK captured the event ${id}.`
          : `[mothtrap] debug: the SDK dropped the event. The cause is ${cause}.`,
      );
    }
    return id;
  }
}
