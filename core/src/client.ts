import { hideKey } from "./key";
import { newScope, type Scope } from "./scope";
import {
  byteLength,
  cutString,
  isSensitiveKey,
  normalize,
  normalizeMap,
  safeText,
} from "./serialize";
import { toExceptions } from "./stack";
import type { Transport } from "./transport";
import type {
  BaseOptions,
  Breadcrumb,
  CaptureContext,
  ExceptionValue,
  Frame,
  Level,
  MothtrapEvent,
  RequestData,
  User,
} from "./types";
import { uuid } from "./uuid";

const MAX_EVENT_BYTES = 1024 * 1024;
const LOOP_WINDOW_MS = 1000;
/** The time window of maxEvents(). */
const LIMIT_WINDOW_MS = 60 * 60 * 1000;

export const iso = (): string => new Date().toISOString();

export function matches(value: string, patterns: (string | RegExp)[] | undefined): boolean {
  return (patterns ?? []).some((pattern) =>
    // test() of a pattern with the flag g starts where the last match ended.
    typeof pattern === "string" ? value.includes(pattern) : pattern && value.search(pattern) >= 0,
  );
}

/** Removes the fields that are undefined or an empty object. */
export function compact<T extends object>(value: T): T {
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

// Throws a RangeError when the stack has no space for this count of calls. In
// Node 22, a native function that fails on a full stack can stop the process,
// and no catch gets its error. This check is only JavaScript, so a catch does.
function needStack(calls: number): number {
  return calls && 1 + needStack(calls - 1);
}

/**
 * The part of the client that does not depend on the runtime. The browser
 * SDK and the Node SDK extend it. The subclass gives the transport, the
 * platform, the contexts and the request of the runtime.
 */
export abstract class BaseClient<O extends BaseOptions = BaseOptions> {
  readonly options: O;
  readonly transport: Transport;
  /** The scope outside of withScope. */
  protected readonly scope: Scope = newScope();
  /** The functions that close() runs. @internal */
  readonly cleanups: (() => void)[] = [];
  protected abstract readonly platform: string;
  private readonly seen = new WeakSet<object>();
  private readonly recent = new Map<string, number>();
  private readonly logged = new Set<string>();
  private readonly console: Pick<Console, "error" | "warn">;
  /** The count of events of the time window, and the start of this window. */
  private events = 0;
  private since = 0;
  /** True while a hook of the app runs. The hook makes no new event and no new breadcrumb. */
  private inHook = false;

  constructor(
    options: O,
    transport: (log: (message: string) => void, warn: (message: string) => void) => Transport,
  ) {
    this.options = options;
    // Keep the console of the app before the breadcrumbs wrap it.
    this.console = { error: console.error.bind(console), warn: console.warn.bind(console) };
    this.transport = transport(
      (message) => this.warn(message),
      (message) => this.print("warn", message),
    );
  }

  /** The scope of the code that runs now. */
  protected current(): Scope {
    return this.scope;
  }

  /** Changes the exceptions after the parse, for example the frame paths. */
  protected prepare(_exceptions: ExceptionValue[]): void {}

  /** Returns false to drop an error, from its newest frame. */
  protected keep(_top: Frame | undefined): boolean {
    return true;
  }

  /** The most events of one hour. */
  protected maxEvents(): number {
    return Infinity;
  }

  /** The contexts of the runtime. The contexts of the scope come after them. */
  protected abstract contexts(): Record<string, Record<string, unknown>>;

  protected abstract request(scope: Scope): RequestData | undefined;

  /** Adds the fields of the runtime to the event before beforeSend. */
  protected extend(_event: MothtrapEvent, _scope: Scope): void {}

  /** With sendUserIp and no ip_address, ask the server to use the client address. */
  protected inferIp(): boolean {
    return true;
  }

  /** Logs one SDK error one time to the console. */
  warn(message: string): void {
    if (this.logged.has(message)) return;
    this.logged.add(message);
    this.print("error", message);
  }

  private print(level: "error" | "warn", message: string): void {
    try {
      this.console[level](
        `[mothtrap] ${hideKey(message, (this.options as { key?: unknown }).key)}`,
      );
    } catch {
      // The console is not available.
    }
  }

  // Runs a hook of the app. A hook that logs or captures does not call itself again.
  // The hook can remove personal data. So the SDK never uses the value of before
  // the hook: if the hook gives no valid value, the value is lost.
  private hook<T extends object>(
    name: "beforeSend" | "beforeBreadcrumb",
    what: "event" | "breadcrumb",
    run: () => T | null | undefined,
  ): T | null | undefined {
    this.inHook = true;
    try {
      const out = run() as any;
      if (out === null || out === undefined) return null;
      let got = `no ${what}`;
      if (typeof out.then === "function") {
        got = "a promise";
        // A rejection of this promise is not an error of the app.
        out.then(undefined, () => {});
      } else if (
        what === "event"
          ? out.exceptions || out.message
          : typeof out === "object" && !Array.isArray(out)
      ) {
        return out;
      }
      this.warn(
        `${name} returned ${got}, so the ${what} is lost. It must return the ${what} or null, not a promise.`,
      );
      return null;
    } finally {
      this.inHook = false;
    }
  }

  // True when the window has no space for an event. So a page that stays open
  // for a day sends its next errors, and a loop of errors sends few of them.
  private full(): boolean {
    const max = this.maxEvents();
    if (performance.now() - this.since >= LIMIT_WINDOW_MS) this.events = 0;
    if (this.events < max) return false;
    this.warn(
      `The page sent ${max} events in one hour (maxEventsPerPage). The SDK drops the new events until the hour ends.`,
    );
    return true;
  }

  // True when the SDK can send one more event. The SDK asks before it builds
  // the event, so an event that it drops costs almost nothing.
  private ready(): boolean {
    needStack(500);
    return this.enabled && !this.inHook && !this.full() && this.transport.accepts("event");
  }

  private sampled(): boolean {
    const rate = this.options.sampleRate;
    return rate === undefined || Math.random() < rate;
  }

  get enabled(): boolean {
    return this.options.enabled !== false && !this.transport.disabled && !this.transport.closed;
  }

  /**
   * Sends an error. Returns the event id, or undefined when the SDK dropped
   * the error. Never throws.
   */
  captureException(error: unknown, context: CaptureContext = {}): string | undefined {
    const known = error !== null && typeof error === "object" ? error : undefined;
    try {
      if ((known && this.seen.has(known)) || !this.ready()) return undefined;
      if (known) this.seen.add(known);
      if (!this.sampled()) return undefined;
      const mechanism = context.mechanism ?? { type: "generic", handled: true };
      const exceptions = toExceptions(error, mechanism, this.options.scrub !== false);
      this.prepare(exceptions);
      const first = exceptions[0] as ExceptionValue;
      const title = `${first.type}: ${first.message}`;
      if (matches(title, this.options.ignoreErrors)) return undefined;
      const top = first.frames?.[0];
      if (!this.keep(top)) return undefined;
      if (
        mechanism.handled === false &&
        this.isLoop(`${title}|${top?.abs_path ?? ""}:${top?.line}:${top?.column}`)
      ) {
        return undefined;
      }
      return this.send({ level: context.level ?? "error", exceptions }, context, error);
    } catch (failure) {
      // With a full stack, a frame that has more stack can send the error.
      if (known) this.seen.delete(known);
      this.warn(`captureException failed, so the event is lost: ${safeText(failure)}`);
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
      if (!this.ready() || !this.sampled()) return undefined;
      const scrub = this.options.scrub !== false;
      const text = safeText(message);
      const params = context.params;
      const values: unknown[] = [];
      const formatted = params
        ? text.replace(/\{([\w.]+)\}/g, (whole, name: string) => {
            if (!(name in params)) return whole;
            const value = scrub && isSensitiveKey(name) ? "[Filtered]" : params[name];
            values.push(value);
            return typeof value === "string"
              ? value
              : (JSON.stringify(normalize(value, scrub)) ?? safeText(value));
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
      this.warn(`captureMessage failed, so the event is lost: ${safeText(failure)}`);
      return undefined;
    }
  }

  addBreadcrumb(breadcrumb: Breadcrumb): void {
    if (this.inHook) return;
    try {
      let crumb: Breadcrumb | null | undefined = { timestamp: iso(), ...breadcrumb };
      const { beforeBreadcrumb } = this.options;
      if (beforeBreadcrumb) {
        const built = crumb;
        crumb = this.hook("beforeBreadcrumb", "breadcrumb", () => beforeBreadcrumb(built));
      }
      if (!crumb) return;
      if (crumb.message !== undefined) crumb.message = cutString(String(crumb.message), 8192);
      if (crumb.category !== undefined) crumb.category = cutString(String(crumb.category), 64);
      if (crumb.data)
        crumb.data = normalizeMap(crumb.data, this.options.scrub !== false, true) ?? {};
      const max = Math.min(this.options.maxBreadcrumbs ?? 50, 100);
      const crumbs = this.current().breadcrumbs;
      crumbs.push(compact(crumb));
      if (crumbs.length > max) crumbs.splice(0, crumbs.length - max);
    } catch (failure) {
      this.warn(`addBreadcrumb failed, so the breadcrumb is lost: ${safeText(failure)}`);
    }
  }

  /** Changes the scope. A bad value logs one error and never throws into the app. */
  private change(run: (scope: Scope) => void): void {
    try {
      run(this.current());
    } catch (failure) {
      this.warn(`The SDK cannot use a value of the scope: ${safeText(failure)}`);
    }
  }

  setUser(user: User | null): void {
    this.change((scope) => {
      if (user) scope.user = { ...user };
      else delete scope.user;
    });
  }

  setTag(key: string, value: string): void {
    this.change((scope) => {
      scope.tags[key] = safeText(value);
    });
  }

  setTags(tags: Record<string, string>): void {
    this.change((scope) => {
      for (const [key, value] of Object.entries(tags)) scope.tags[key] = safeText(value);
    });
  }

  setContext(name: string, context: Record<string, unknown> | null): void {
    this.change((scope) => {
      if (context) scope.contexts[name] = context;
      else delete scope.contexts[name];
    });
  }

  setExtra(key: string, value: unknown): void {
    this.change((scope) => {
      scope.extra[key] = value;
    });
  }

  setFingerprint(fingerprint: string[] | null): void {
    this.change((scope) => {
      if (fingerprint?.length) scope.fingerprint = fingerprint.map(safeText);
      else delete scope.fingerprint;
    });
  }

  setTransaction(name: string | null): void {
    this.change((scope) => {
      if (name) scope.transaction = safeText(name);
      else delete scope.transaction;
    });
  }

  /** Sends the queue now. Resolves true when nothing waits to send. */
  flush(timeoutMs?: number): Promise<boolean> {
    return this.transport.flush(timeoutMs);
  }

  /** Sends the queue and removes the handlers. */
  async close(timeoutMs?: number): Promise<boolean> {
    for (const cleanup of this.cleanups.splice(0).reverse()) cleanup();
    const done = await this.flush(timeoutMs);
    this.transport.close();
    return done;
  }

  private isLoop(signature: string): boolean {
    const time = Date.now();
    const last = this.recent.get(signature);
    this.recent.set(signature, time);
    if (this.recent.size > 100) this.recent.delete(this.recent.keys().next().value as string);
    return last !== undefined && time - last < LOOP_WINDOW_MS;
  }

  private user(scope: Scope): MothtrapEvent["user"] {
    const user = scope.user;
    const options = this.options;
    const infer = options.sendUserIp && this.inferIp();
    if (!user && !infer) return undefined;
    const out: NonNullable<MothtrapEvent["user"]> = {};
    if (user?.id !== undefined && user.id !== null) {
      out.id =
        typeof user.id === "number" && Number.isInteger(user.id)
          ? user.id
          : cutString(safeText(user.id), 128);
    }
    if (options.sendUserEmail && user?.email) out.email = cutString(user.email, 256);
    if (options.sendUserName) {
      if (user?.username) out.username = cutString(user.username, 128);
      if (user?.name) out.name = cutString(user.name, 256);
    }
    if (options.sendUserIp) {
      if (user?.ip_address) out.ip_address = user.ip_address;
      else if (infer) out.infer_ip = true;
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
    const scrub = options.scrub !== false;
    const scope = this.current();
    const tags: Record<string, string> = {};
    for (const [key, value] of Object.entries({ ...scope.tags, ...context.tags })) {
      if (key.length <= 64) tags[key] = cutString(safeText(value), 200);
    }
    const contexts = this.contexts();
    for (const [name, value] of Object.entries({ ...scope.contexts, ...context.contexts })) {
      const normal = normalizeMap(value, scrub);
      if (normal) contexts[name] = normal;
    }
    const fingerprint = context.fingerprint ?? scope.fingerprint;
    let event: MothtrapEvent | null | undefined = compact({
      timestamp: iso(),
      platform: this.platform,
      ...partial,
      release: options.release ? cutString(options.release, 200) : undefined,
      dist: options.dist ? cutString(options.dist, 64) : undefined,
      environment: options.environment ? cutString(options.environment, 64) : undefined,
      transaction: scope.transaction ? cutString(scope.transaction, 200) : undefined,
      user: this.user(scope),
      request: this.request(scope),
      breadcrumbs: scope.breadcrumbs.slice(),
      contexts,
      tags,
      extra: normalizeMap({ ...scope.extra, ...context.extra }, scrub),
      fingerprint: fingerprint?.length
        ? fingerprint.map((part) => cutString(safeText(part), 200))
        : undefined,
    } as MothtrapEvent);
    this.extend(event, scope);
    const { beforeSend } = options;
    if (beforeSend) {
      const built = event;
      event = this.hook("beforeSend", "event", () =>
        beforeSend(built, { originalException: original }),
      );
      if (!event) return undefined;
    }
    const id = uuid();
    if (!this.transport.add({ type: "event", id, ...this.encode(event) })) return undefined;
    if (!this.events++) this.since = performance.now();
    return id;
  }

  // The event as JSON. The transport never encodes it again. An event of more
  // than 1 MiB loses its extra, then its breadcrumbs, frames and contexts.
  private encode(event: MothtrapEvent): { json: string; size: number } {
    const cuts = [
      () => delete event.extra,
      () => delete event.breadcrumbs,
      () => {
        for (const exception of event.exceptions ?? []) {
          if (exception.frames) exception.frames = exception.frames.slice(0, 50);
        }
      },
      () => {
        delete event.contexts;
        if (event.message) event.message = { formatted: event.message.formatted.slice(0, 1024) };
      },
    ];
    for (;;) {
      const json = JSON.stringify(event);
      const size = byteLength(json);
      const cut = size > MAX_EVENT_BYTES && cuts.shift();
      if (!cut) return { json, size };
      cut();
    }
  }
}
