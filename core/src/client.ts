import { hideKey } from "./key";
import { BROWSER } from "./runtime";
import { newScope, type Scope } from "./scope";
import {
  byteLength,
  cutString,
  type KeyRule,
  keyRule,
  listOf,
  normalize,
  normalizeMap,
  safeText,
  scrubbed,
  sendAll,
  squash,
  tagOf,
  textOf,
  words,
} from "./serialize";
import { attempt, errorFields, titleOf, toExceptions } from "./stack";
import type { Transport } from "./transport";
import type {
  BaseOptions,
  Breadcrumb,
  CaptureContext,
  ExceptionValue,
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

const LEVELS: unknown[] = ["debug", "info", "warning", "error", "critical", "fatal"];

/** The options with patterns. In ignoreTransactions, a text is the full name, and * is each text. */
type PatternOption = "ignoreErrors" | "ignoreTransactions" | "allowUrls" | "denyUrls";
const PATTERN_OPTIONS = ["ignoreErrors", "ignoreTransactions", "allowUrls", "denyUrls"] as const;

// Equal, with * as each text. The marks at the two ends hold the first and the last
// part in their places. A RegExp from the text is slow on a hostile name.
function isGlob(text: string, pattern: string): boolean {
  let at = 0;
  return `\0${pattern}\0`.split("*").every((part) => {
    const next = `\0${text}\0`.indexOf(part, at);
    at = next + part.length;
    return next >= 0;
  });
}

const short = (value: string | undefined, max: number) =>
  value ? cutString(value, max) : undefined;

/** The words of an email address, of the name of a person and of an IP address. Each group has an option. */
const PRIVATE_USER =
  /(?:^|_)(?:((?:e_?)?mail(?:_?address)?$|correo$)|((?:first|middle|last|full|display|given|family|user|nick)_?name$|surname$|apellidos?$)|ip(?:s|v[46]|addr(?:ess)?)?(?:_|$)|remote_addr)|^((?:name|nombre|(?:user_?)?login)$)/;
/** The words of a phone number, an address and a birth date. */
const CONTACT =
  /phone|mobile|address|street|birth|telefono|celular|direccion|nacimiento|(^|_)(cell|tel|dob|calle)(_|$)/;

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
  readonly rule: KeyRule;
  /** The scope outside of withScope. */
  protected scope: Scope = newScope();
  /** The functions that close() runs. @internal */
  readonly cleanups: (() => void)[] = [];
  /** The breadcrumbs that the Node SDK made by itself. */
  private readonly automatic: WeakSet<Breadcrumb> = new WeakSet();
  protected abstract readonly platform: string;
  private readonly seen = new WeakSet<object>();
  private readonly recent = new Map<string, number>();
  private readonly logged = new Set<string>();
  private readonly console: Pick<Console, "error" | "warn" | "log">;
  /** The count of events of the time window, and the start of this window. */
  private events = 0;
  private since = 0;
  /**
   * 1 while a hook of the app runs, and 2 while the console of the app runs. This
   * code makes no new event, no new breadcrumb and no new debug line.
   */
  private inHook: 0 | 1 | 2 = 0;

  constructor(
    options: O,
    transport: (log: (message: string) => void, warn: (message: string) => void) => Transport,
  ) {
    this.options = options;
    this.rule = options.scrub === false ? sendAll : keyRule(options.scrubAllow);
    // Keep the console of the app before the breadcrumbs wrap it.
    const { error, warn, log } = console;
    this.console = { error, warn, log };
    this.transport = transport(
      (message) => this.warn(message),
      (message) => this.print("warn", message),
    );
    // Tell now about a bad pattern.
    for (const name of PATTERN_OPTIONS) this.matches(name, "");
    const { minLevel } = options;
    if (!BROWSER && minLevel && !LEVELS.includes(minLevel)) {
      this.warn("The SDK ignores minLevel, because it is not a level.");
    }
  }

  /** The scope of the code that runs now. */
  protected current(): Scope {
    return this.scope;
  }

  /** Changes the exceptions after the parse, for example the frame paths. */
  protected prepare(_exceptions: ExceptionValue[]): void {}

  /** The option that drops an error because of its message or its frames. */
  protected filter(_exceptions: ExceptionValue[]): string | undefined {
    return undefined;
  }

  /** The transaction of an event with this scope. */
  protected transaction(scope: Scope): string | undefined {
    return scope.transaction;
  }

  /** Sets Error.stackTraceLimit when its value is a smaller number. */
  protected raiseStackLimit(fallback: number): void {
    const { stackTraceLimit: limit = fallback } = this.options;
    // Firefox has no such field.
    const errors = Error as { stackTraceLimit?: number };
    const before = errors.stackTraceLimit;
    if (typeof limit !== "number" || typeof before !== "number" || before >= limit) return;
    try {
      errors.stackTraceLimit = limit;
      if (BROWSER) return;
      this.cleanups.push(() => {
        // The app can have its own value now.
        if (errors.stackTraceLimit === limit) errors.stackTraceLimit = before;
      });
    } catch {
      // The app froze the object Error.
    }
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

  private print(level: "error" | "warn" | "log", message: string): void {
    const before = this.inHook;
    // The console of the app can add a breadcrumb or send a message. That must
    // not start this line again.
    this.inHook = 2;
    try {
      this.console[level].call(
        console,
        `[mothtrap] ${hideKey(message, (this.options as { key?: unknown }).key)}`,
      );
    } catch {
      // The console is not available.
    }
    this.inHook = before;
  }

  /** With the option debug, writes one line. The line never has the key or the data of an event. */
  debug(message: string): void {
    if (this.options.debug && this.inHook !== 2) this.print("log", `debug: ${message}`);
  }

  // Tells why an event does not go out.
  private drop(cause: string): undefined {
    this.debug(`the SDK dropped the event. The cause is ${cause}.`);
  }

  /** True when a pattern of the option matches the text. A bad pattern matches nothing. */
  protected matches(name: PatternOption, text: string): boolean {
    const options = this.options as { [K in PatternOption]?: (string | RegExp)[] };
    return listOf(options[name]).some((pattern) => {
      try {
        // An empty text is in each value.
        if (pattern && typeof pattern === "string")
          return name === "ignoreTransactions" ? isGlob(text, pattern) : text.includes(pattern);
        // test() of a pattern with the flag g starts where the last match ended.
        if (tagOf(pattern) === "RegExp") return text.search(pattern) >= 0;
        throw "it is not a text or a RegExp";
      } catch (failure) {
        this.warn(`The SDK ignores a pattern of ${name}, because ${safeText(failure)}.`);
        return false;
      }
    });
  }

  // Runs a hook of the app. A hook that logs or captures does not call itself again.
  // The hook can remove personal data. So the SDK never uses the value of before
  // the hook: if the hook gives no valid value, the value is lost.
  private hook<T extends object>(
    name: "beforeSend" | "beforeBreadcrumb",
    what: "event" | "breadcrumb",
    run: () => T | null | undefined,
  ): T | null | undefined {
    this.inHook = 1;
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
      this.warn(`${name} returned ${got}, so the ${what} is lost. Return the ${what} or null.`);
      return null;
    } finally {
      this.inHook = 0;
    }
  }

  // True when the window has no space for an event. So a page that stays open
  // for a day sends its next errors, and a loop of errors sends few of them.
  private full(): boolean {
    const max = this.maxEvents();
    if (performance.now() - this.since >= LIMIT_WINDOW_MS) this.events = 0;
    if (this.events < max) return false;
    this.warn(
      `The page sent ${max} events in one hour (maxEventsPerPage). The SDK drops the events until the hour ends.`,
    );
    return true;
  }

  // Why the SDK does not send this event, or undefined. The SDK asks before it
  // builds the event, so an event that it drops costs almost nothing.
  private refusal(level: Level, title: () => string): string | undefined {
    if (!BROWSER) needStack(500);
    const { ignoreErrors, ignoreTransactions, minLevel, sampleRate } = this.options;
    if (!this.enabled)
      // In a page, init makes no client with enabled: false.
      return !BROWSER && this.options.enabled === false
        ? "enabled: false"
        : this.transport.disabled || "close()";
    if (this.inHook) return "a hook that captures";
    const rank = LEVELS.indexOf(level);
    if (rank >= 0 && rank < LEVELS.indexOf(minLevel)) return "minLevel";
    if (ignoreErrors && this.matches("ignoreErrors", title())) return "ignoreErrors";
    if (
      ignoreTransactions &&
      this.matches("ignoreTransactions", this.transaction(this.current()) ?? "")
    )
      return "ignoreTransactions";
    if (sampleRate !== undefined && Math.random() >= sampleRate) return "sampleRate";
    if (this.full()) return "maxEventsPerPage";
    return this.transport.accepts("event") ? undefined : this.transport.refusal;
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
      const { mechanism = { type: "generic", handled: true }, level = "error" } = context;
      if (known && this.seen.has(known)) return this.drop("a second capture");
      const refusal = this.refusal(level, () => {
        const { type, message } = titleOf(error, this.rule);
        return `${type}: ${message}`;
      });
      // A second capture of an error object has no second chance.
      if (known && (!refusal || refusal === "sampleRate")) this.seen.add(known);
      if (refusal) return this.drop(refusal);
      const exceptions = toExceptions(error, mechanism, this.rule, context.stack);
      this.prepare(exceptions);
      const filter = this.filter(exceptions);
      if (filter) return this.drop(filter);
      const { type, message, frames } = exceptions[0] as ExceptionValue;
      const top = frames?.[0];
      if (
        mechanism.handled === false &&
        this.isLoop(`${type}: ${message}|${top?.abs_path ?? ""}:${top?.line}:${top?.column}`)
      ) {
        return this.drop("a loop");
      }
      return this.send({ level, exceptions }, context, error);
    } catch (failure) {
      // With a full stack, a frame that has more stack can send the error.
      if (known) this.seen.delete(known);
      return this.fail("captureException", failure);
    }
  }

  private fail(name: string, failure: unknown): undefined {
    this.warn(`${name} failed: ${safeText(failure)}`);
    return this.drop("a fault");
  }

  /** Sends a message. A template can have {placeholders} with values in context.params. */
  captureMessage(
    message: string,
    level: Level = "info",
    context: CaptureContext = {},
  ): string | undefined {
    try {
      const build = () => this.message(message, context.params);
      const refusal = this.refusal(level, () => build().formatted);
      if (refusal) return this.drop(refusal);
      return this.send({ level, message: build() }, context, undefined);
    } catch (failure) {
      return this.fail("captureMessage", failure);
    }
  }

  private message(message: string, params?: Record<string, unknown>) {
    const text = safeText(message);
    const values: unknown[] = [];
    const formatted = params
      ? text.replace(/\{([\w.]+)\}/g, (whole, name: string) => {
          if (!(name in params)) return whole;
          const value = scrubbed(this.rule, name, params[name]);
          values.push(value);
          return textOf(value, this.rule);
        })
      : text;
    const body: NonNullable<MothtrapEvent["message"]> = { formatted: cutString(formatted, 8192) };
    if (formatted !== text) {
      body.template = cutString(text, 8192);
      body.params = normalize(values) as unknown[];
    }
    return body;
  }

  addBreadcrumb(breadcrumb: Breadcrumb): void {
    this.record(breadcrumb, this.current());
  }

  /** Adds a breadcrumb to a scope. In Node, an automatic one never takes the place of one of the app. */
  protected record(breadcrumb: Breadcrumb, scope: Scope, automatic?: boolean): void {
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
      if (crumb.data) crumb.data = normalizeMap(crumb.data, this.rule, true) ?? {};
      const max = Math.min(this.options.maxBreadcrumbs ?? 50, 100);
      const crumbs = scope.breadcrumbs;
      crumbs.push(compact(crumb));
      if (BROWSER) {
        if (crumbs.length > max) crumbs.splice(0, crumbs.length - max);
        return;
      }
      if (automatic) this.automatic.add(crumb);
      for (let extra = crumbs.length - max; extra > 0; extra--) {
        const at = crumbs.findIndex((other) => this.automatic.has(other));
        crumbs.splice(Math.max(at, 0), 1);
      }
    } catch (failure) {
      this.warn(`addBreadcrumb failed: ${safeText(failure)}`);
    }
  }

  /** Changes the scope. A bad value logs one error and never throws into the app. */
  private change(run: (scope: Scope) => void): void {
    try {
      run(this.current());
    } catch (failure) {
      this.warn(`The change of the scope failed: ${safeText(failure)}`);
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
    if (this.recent.size > 100) this.recent.clear();
    this.recent.set(signature, time);
    return last !== undefined && time - last < LOOP_WINDOW_MS;
  }

  // For a private field of the user: true when the app did not set its option.
  private hidden(field: string): boolean | undefined {
    const match = PRIVATE_USER.exec(words(field));
    if (!match) return undefined;
    const option = match[1]
      ? "sendUserEmail"
      : match[2] || match[3]
        ? "sendUserName"
        : "sendUserIp";
    if (this.options[option]) return false;
    if (!this.logged.has(option)) {
      this.logged.add(option);
      this.debug(`the SDK removed ${squash(field)} of the user. To send it, set ${option}.`);
    }
    return true;
  }

  // The user of the event. The list `moved` gets the names of the fields that
  // the protocol does not know.
  private user(scope: Scope, moved: string[]): MothtrapEvent["user"] {
    const user = scope.user;
    const options = this.options;
    const infer = options.sendUserIp && this.inferIp();
    if (!user && !infer) return undefined;
    const out: NonNullable<MothtrapEvent["user"]> = {};
    const { id, email, username, name, ip_address, data, ...others } = user ?? {};
    if (id !== undefined && id !== null) {
      out.id = typeof id === "number" && Number.isInteger(id) ? id : cutString(safeText(id), 128);
    }
    for (const [key, value] of Object.entries({ email, username, name, ip_address })) {
      if (value && !this.hidden(key)) out[key] = cutString(value, key === "username" ? 128 : 256);
    }
    if (infer && !out.ip_address) out.infer_ip = true;
    // The fields that the protocol does not know. The object can be a record of
    // a database, so a private field at each depth stays out.
    const more = normalizeMap(others, (key, param) => {
      const hidden = this.hidden(key);
      return hidden ? 3 : this.rule(key, param, hidden !== false && CONTACT.test(words(key)));
    });
    const own = normalizeMap(data, this.rule);
    for (const key of Object.keys(more ?? {})) if (!own || !(key in own)) moved.push(key);
    out.data = { ...more, ...own };
    return compact(out);
  }

  private send(
    partial: Pick<MothtrapEvent, "level"> & Partial<MothtrapEvent>,
    context: CaptureContext,
    original: unknown,
  ): string | undefined {
    const options = this.options;
    const scope = this.current();
    const tags: Record<string, string> = {};
    const all = { ...compact({ ...options.tags }), ...scope.tags, ...context.tags };
    for (const [key, value] of Object.entries(all)) {
      if (key.length <= 64) tags[key] = cutString(safeText(value), 200);
    }
    const contexts = this.contexts();
    const moved: string[] = [];
    const own = { ...scope.contexts, ...context.contexts };
    const fields = errorFields(original, options.sendErrorProperties, this.rule);
    if (fields) contexts.exception = fields;
    for (const [name, value] of Object.entries(own)) {
      const normal = normalizeMap(value, this.rule);
      if (normal) contexts[name] = normal;
    }
    const fingerprint = context.fingerprint ?? scope.fingerprint;
    let event: MothtrapEvent | null | undefined = compact({
      timestamp: iso(),
      platform: this.platform,
      ...partial,
      release: short(options.release, 200),
      dist: short(options.dist, 64),
      environment: short(options.environment, 64),
      transaction: short(scope.transaction, 200),
      user: this.user(scope, moved),
      request: this.request(scope),
      breadcrumbs: scope.breadcrumbs.slice(),
      contexts,
      tags,
      extra: normalizeMap({ ...scope.extra, ...context.extra }, this.rule),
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
      if (!event) return this.drop("beforeSend");
    }
    const id = uuid();
    const sent = event;
    // Removes what the SDK adds by itself, and keeps the data that the app set.
    const lighten = () => {
      attempt(() => {
        if (!own.exception) delete sent.contexts?.exception;
        for (const key of moved) delete sent.user?.data?.[key];
        if (!BROWSER && sent.breadcrumbs)
          sent.breadcrumbs = sent.breadcrumbs.filter((crumb) => !this.automatic.has(crumb));
        for (const exception of sent.exceptions!) exception.frames?.splice(10);
      });
      return JSON.stringify(sent);
    };
    if (!this.transport.add({ type: "event", id, lighten, ...this.encode(sent, lighten) }))
      return this.drop(this.transport.refusal);
    if (!this.events++) this.since = performance.now();
    return id;
  }

  // The event as JSON. An event of more than 1 MiB first loses what the SDK adds
  // by itself, then its extra, its breadcrumbs and its contexts.
  private encode(event: MothtrapEvent, lighten: () => unknown): { json: string; size: number } {
    const cuts = [
      lighten,
      () => delete event.extra,
      () => delete event.breadcrumbs,
      () => {
        delete event.contexts;
        delete event.message?.params;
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
