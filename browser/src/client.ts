import { cleanUrl, instrument } from "./breadcrumbs";
import { byteLength, cutString, normalize, normalizeMap } from "./serialize";
import { toExceptions } from "./stack";
import { Transport } from "./transport";
import type {
  Breadcrumb,
  CaptureContext,
  ExceptionValue,
  Level,
  MothtrapEvent,
  Options,
  User,
} from "./types";
import { uuid } from "./uuid";
import { SDK_VERSION } from "./version";

const MAX_EVENT_BYTES = 1024 * 1024;
const LOOP_WINDOW_MS = 1000;

const iso = () => new Date().toISOString();

/** A server key is a secret: mts_, or rbs_ from a server older than Mothtrap v0.5.0. */
export function isServerKey(key: unknown): boolean {
  return /^(mts|rbs)_/.test(String(key));
}

function matches(value: string, patterns: (string | RegExp)[] | undefined): boolean {
  return (patterns ?? []).some((pattern) =>
    typeof pattern === "string" ? value.includes(pattern) : pattern.test(value),
  );
}

function compact<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) {
    const field = value[key];
    if (
      field === undefined ||
      (field !== null && typeof field === "object" && Object.keys(field).length === 0)
    ) {
      delete value[key];
    }
  }
  return value;
}

function browserContext(): Record<string, unknown> | undefined {
  const data = (
    navigator as Navigator & { userAgentData?: { brands?: { brand: string; version: string }[] } }
  ).userAgentData;
  const brand =
    data?.brands?.find((entry) => !/not.?a.?brand|chromium/i.test(entry.brand)) ??
    data?.brands?.find((entry) => !/not.?a.?brand/i.test(entry.brand));
  return brand ? { name: brand.brand, version: brand.version } : undefined;
}

/** The state that each event of this page gets. */
interface Scope {
  user?: User;
  tags: Record<string, string>;
  extra: Record<string, unknown>;
  contexts: Record<string, Record<string, unknown>>;
  fingerprint?: string[];
  transaction?: string;
}

export class Client {
  readonly options: Options;
  readonly transport: Transport;
  private readonly scope: Scope = { tags: {}, extra: {}, contexts: {} };
  private breadcrumbs: Breadcrumb[] = [];
  private readonly seen = new WeakSet<object>();
  private readonly recent = new Map<string, number>();
  private readonly logged = new Set<string>();
  private readonly log: (...args: unknown[]) => void;
  private events = 0;
  private readonly cleanups: (() => void)[] = [];

  constructor(options: Options) {
    this.options = options;
    // Keep the console of the app before the breadcrumbs wrap it.
    this.log = console.error.bind(console);
    const sdk = options.sdk ?? {
      name: "mothtrap.javascript.browser",
      version: SDK_VERSION,
      packages: [{ name: "npm:@mothtrap/browser", version: SDK_VERSION }],
    };
    this.transport = new Transport({
      url: options.url,
      key: options.key,
      sdk,
      timeout: options.timeout ?? 10_000,
      compress: options.compress ?? false,
      fetch: options.fetch ?? globalThis.fetch.bind(globalThis),
      log: (message) => this.warn(message),
    });
    // A server key is a secret. Send nothing, so that the key does not go
    // into the query string and the server logs.
    if (isServerKey(options.key)) {
      this.transport.disabled = true;
      this.warn(
        "The key is a server key (mts_ or rbs_). The SDK sends nothing. Use the browser key (mtp_ or rbp_) in the front end, and rotate the server key.",
      );
    }
  }

  /** Installs the global handlers and the breadcrumbs. */
  install(): void {
    if (this.transport.disabled) return;
    const own = cleanUrl(this.options.url).replace(/\/+$/, "");
    this.cleanups.push(
      instrument(
        (crumb) => this.addBreadcrumb(crumb),
        this.options.breadcrumbs ?? {},
        (url) => url.startsWith(own) && url.includes("/api/ingest/"),
        this.options.scrub !== false,
      ),
    );
    if (this.options.globalHandlers !== false) {
      const onError = (event: ErrorEvent) => {
        const error =
          event.error ??
          Object.assign(new Error(event.message || "Unknown error"), {
            stack: `Error\n    at ${event.filename || "<anonymous>"}:${event.lineno || 0}:${event.colno || 0}`,
          });
        this.captureException(error, { mechanism: { type: "onerror", handled: false } });
      };
      const onRejection = (event: PromiseRejectionEvent) => {
        this.captureException(event.reason, {
          mechanism: { type: "onunhandledrejection", handled: false },
        });
      };
      addEventListener("error", onError);
      addEventListener("unhandledrejection", onRejection);
      this.cleanups.push(() => {
        removeEventListener("error", onError);
        removeEventListener("unhandledrejection", onRejection);
      });
    }
    const onHide = () => this.transport.flushQueue(true);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") onHide();
    };
    addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    this.cleanups.push(() => {
      removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
    });
  }

  /** Logs one SDK error one time to the console of the page. */
  warn(message: string): void {
    if (this.logged.has(message)) return;
    this.logged.add(message);
    try {
      this.log(`[mothtrap] ${message}`);
    } catch {
      // The console is not available.
    }
  }

  get enabled(): boolean {
    return this.options.enabled !== false && !this.transport.disabled && !this.transport.closed;
  }

  /**
   * Sends an error. Returns the event id, or undefined when the SDK dropped
   * the error. Never throws.
   */
  captureException(error: unknown, context: CaptureContext = {}): string | undefined {
    try {
      if (!this.enabled) return undefined;
      if (error !== null && typeof error === "object") {
        if (this.seen.has(error)) return undefined;
        this.seen.add(error);
      }
      const mechanism = context.mechanism ?? { type: "generic", handled: true };
      const exceptions = toExceptions(error, mechanism, this.options.scrub !== false);
      const first = exceptions[0] as ExceptionValue;
      const title = `${first.type}: ${first.message}`;
      if (matches(title, this.options.ignoreErrors)) return undefined;
      const top = first.frames?.[0];
      const url = top?.abs_path ?? "";
      if (url && matches(url, this.options.denyUrls)) return undefined;
      if (url && this.options.allowUrls?.length && !matches(url, this.options.allowUrls))
        return undefined;
      if (
        mechanism.handled === false &&
        this.isLoop(`${title}|${url}:${top?.line}:${top?.column}`)
      ) {
        return undefined;
      }
      return this.send({ level: context.level ?? "error", exceptions }, context, error);
    } catch (failure) {
      this.warn(`captureException failed: ${String(failure)}`);
      return undefined;
    }
  }

  /** Sends a message. A template can have {placeholders} with values in context.params. */
  captureMessage(
    message: string,
    level: Level = "info",
    context: CaptureContext = {},
  ): string | undefined {
    try {
      if (!this.enabled) return undefined;
      const text = String(message);
      const params = context.params;
      const values: unknown[] = [];
      const formatted = params
        ? text.replace(/\{([\w.]+)\}/g, (whole, name: string) => {
            if (!(name in params)) return whole;
            values.push(params[name]);
            const value = params[name];
            return typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
          })
        : text;
      const body: MothtrapEvent["message"] = { formatted: cutString(formatted, 8192) };
      if (formatted !== text) {
        body.template = cutString(text, 8192);
        body.params = normalize(values) as unknown[];
      }
      if (matches(formatted, this.options.ignoreErrors)) return undefined;
      return this.send({ level, message: body }, context, undefined);
    } catch (failure) {
      this.warn(`captureMessage failed: ${String(failure)}`);
      return undefined;
    }
  }

  addBreadcrumb(breadcrumb: Breadcrumb): void {
    try {
      let crumb: Breadcrumb | null | undefined = { timestamp: iso(), ...breadcrumb };
      if (this.options.beforeBreadcrumb) crumb = this.options.beforeBreadcrumb(crumb);
      if (!crumb) return;
      if (crumb.message !== undefined) crumb.message = cutString(String(crumb.message), 8192);
      if (crumb.category !== undefined) crumb.category = cutString(String(crumb.category), 64);
      if (crumb.data) crumb.data = normalizeMap(crumb.data, this.options.scrub !== false) ?? {};
      const max = Math.min(this.options.maxBreadcrumbs ?? 50, 100);
      this.breadcrumbs.push(compact(crumb));
      if (this.breadcrumbs.length > max) this.breadcrumbs.splice(0, this.breadcrumbs.length - max);
    } catch {
      // A breadcrumb never breaks the app.
    }
  }

  setUser(user: User | null): void {
    if (user) this.scope.user = { ...user };
    else delete this.scope.user;
  }

  setTag(key: string, value: string): void {
    this.scope.tags[key] = String(value);
  }

  setTags(tags: Record<string, string>): void {
    for (const [key, value] of Object.entries(tags)) this.setTag(key, value);
  }

  setContext(name: string, context: Record<string, unknown> | null): void {
    if (context) this.scope.contexts[name] = context;
    else delete this.scope.contexts[name];
  }

  setExtra(key: string, value: unknown): void {
    this.scope.extra[key] = value;
  }

  setFingerprint(fingerprint: string[] | null): void {
    if (fingerprint?.length) this.scope.fingerprint = fingerprint.map(String);
    else delete this.scope.fingerprint;
  }

  setTransaction(name: string | null): void {
    if (name) this.scope.transaction = name;
    else delete this.scope.transaction;
  }

  /** Sends the queue now. Resolves true when nothing waits to send. */
  flush(timeoutMs?: number): Promise<boolean> {
    return this.transport.flush(timeoutMs);
  }

  /** Sends the queue and removes the handlers and the breadcrumb patches. */
  async close(timeoutMs?: number): Promise<boolean> {
    for (const cleanup of this.cleanups.splice(0).reverse()) cleanup();
    const done = await this.flush(timeoutMs);
    this.transport.closed = true;
    return done;
  }

  private isLoop(signature: string): boolean {
    const time = Date.now();
    const last = this.recent.get(signature);
    this.recent.set(signature, time);
    if (this.recent.size > 100) this.recent.delete(this.recent.keys().next().value as string);
    return last !== undefined && time - last < LOOP_WINDOW_MS;
  }

  private user(): MothtrapEvent["user"] {
    const user = this.scope.user;
    const options = this.options;
    if (!user && !options.sendUserIp) return undefined;
    const out: NonNullable<MothtrapEvent["user"]> = {};
    if (user?.id !== undefined && user.id !== null) {
      out.id =
        typeof user.id === "number" && Number.isInteger(user.id)
          ? user.id
          : cutString(String(user.id), 128);
    }
    if (options.sendUserEmail && user?.email) out.email = cutString(user.email, 256);
    if (options.sendUserName) {
      if (user?.username) out.username = cutString(user.username, 128);
      if (user?.name) out.name = cutString(user.name, 256);
    }
    if (options.sendUserIp) {
      if (user?.ip_address) out.ip_address = user.ip_address;
      else out.infer_ip = true;
    }
    const data = normalizeMap(user?.data, options.scrub !== false);
    if (data) out.data = data;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  private send(
    partial: Pick<MothtrapEvent, "level"> & Partial<MothtrapEvent>,
    context: CaptureContext,
    original: unknown,
  ): string | undefined {
    const options = this.options;
    if (this.events >= (options.maxEventsPerPage ?? 100)) return undefined;
    if (options.sampleRate !== undefined && Math.random() >= options.sampleRate) return undefined;
    const scrub = options.scrub !== false;
    const scope = this.scope;
    const tags: Record<string, string> = {};
    for (const [key, value] of Object.entries({ ...scope.tags, ...context.tags })) {
      if (key.length <= 64) tags[key] = cutString(String(value), 200);
    }
    const contexts: Record<string, Record<string, unknown>> = {};
    const browser = browserContext();
    if (browser) contexts.browser = browser;
    contexts.runtime = browser ?? { name: "browser" };
    for (const [name, value] of Object.entries({ ...scope.contexts, ...context.contexts })) {
      const normal = normalizeMap(value, scrub);
      if (normal) contexts[name] = normal;
    }
    const fingerprint = context.fingerprint ?? scope.fingerprint;
    let event: MothtrapEvent | null | undefined = compact({
      timestamp: iso(),
      platform: "javascript",
      ...partial,
      release: options.release ? cutString(options.release, 200) : undefined,
      dist: options.dist ? cutString(options.dist, 64) : undefined,
      environment: options.environment ? cutString(options.environment, 64) : undefined,
      transaction: scope.transaction ? cutString(scope.transaction, 200) : undefined,
      user: this.user(),
      request: {
        url: cutString(location.origin + location.pathname, 2048),
        headers: compact({
          "User-Agent": navigator.userAgent,
          Referer: document.referrer ? cleanUrl(document.referrer) : undefined,
        } as Record<string, string>),
      },
      breadcrumbs: this.breadcrumbs.slice(),
      contexts,
      tags,
      extra: normalizeMap({ ...scope.extra, ...context.extra }, scrub),
      fingerprint: fingerprint?.length
        ? fingerprint.map((part) => cutString(String(part), 200))
        : undefined,
    } as MothtrapEvent);
    if (options.beforeSend) {
      event = options.beforeSend(event, { originalException: original });
      if (!event) return undefined;
    }
    event = this.fit(event);
    this.events++;
    const id = uuid();
    this.transport.add({ type: "event", id, data: event });
    return id;
  }

  /** Cuts an event to 1 MiB: first extra, then breadcrumbs, then frames. */
  private fit(event: MothtrapEvent): MothtrapEvent {
    const size = () => byteLength(JSON.stringify(event));
    if (size() <= MAX_EVENT_BYTES) return event;
    delete event.extra;
    if (size() <= MAX_EVENT_BYTES) return event;
    delete event.breadcrumbs;
    if (size() <= MAX_EVENT_BYTES) return event;
    for (const exception of event.exceptions ?? []) {
      if (exception.frames) exception.frames = exception.frames.slice(0, 50);
    }
    if (size() <= MAX_EVENT_BYTES) return event;
    delete event.contexts;
    if (event.message) event.message = { formatted: event.message.formatted.slice(0, 1024) };
    return event;
  }
}
