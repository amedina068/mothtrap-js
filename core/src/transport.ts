// The transport of protocol v1 (PROTOCOL.md, sections 2 to 7).
//
// It is a background sender: it never holds the code of the app. It sends one
// request at a time, so a server that does not answer costs one connection.
// It obeys Retry-After and Mothtrap-Rate-Limits, retries 3 times with full
// jitter, splits a batch one time on 413, and turns itself off when Mothtrap
// refuses the key. When a send fails and no retry remains, it starts an outage
// pause: it drops the events and opens no connection. Each SDK gives the
// function that sends one request.

import { BROWSER } from "./runtime";
import { safeText } from "./serialize";
import type { MothtrapEvent, SdkInfo } from "./types";

/** A request body, for example a string or bytes. */
export type Body = NonNullable<RequestInit["body"]>;

/** An event as JSON. The transport never encodes an event a second time. */
export interface Item {
  type: string;
  id: string;
  json: string;
  /** The bytes of `json`. */
  size: number;
  /** Removes from the event what the SDK adds by itself. */
  lighten?: (event: MothtrapEvent) => void;
}

/** The status and the headers of an answer. The body comes later, or never. */
export interface Answer {
  /** 0 is an answer that the browser hides: a redirect. */
  status: number;
  header: (name: string) => string | null | undefined;
  /** Reads the body. A body longer than MAX_ANSWER_BYTES gives "". */
  text: () => Promise<string>;
}

/** Sends one request. It rejects after a network error. The signal closes the connection. */
export type Send = (
  body: Body,
  headers: Record<string, string>,
  signal: AbortSignal,
) => Promise<Answer>;

export interface TransportOptions {
  /** The URL of the batch endpoint. */
  endpoint: string;
  /** The headers of each request. */
  headers: Record<string, string>;
  send: Send;
  /** Compresses a body with gzip. Returns undefined to send the body as it is. */
  compress?: (body: string) => Promise<Body | undefined>;
  sdk: SdkInfo;
  /** The time limit of one request, with the body of the answer. */
  timeout: number;
  log: (message: string) => void;
  /** Writes one line for each outage pause. */
  warn: (message: string) => void;
  /** Sends the queue when it has this count of items. It is also the limit of one batch. */
  batchItems: number;
  /** The limit of the bytes of one batch. */
  batchBytes: number;
  /**
   * Drops a new item when this count of items waits to send, retries included.
   * A queue with this count goes out at once.
   */
  maxQueue: number;
  /** Drops a new item when the items that wait have this count of bytes, retries included. */
  maxQueueBytes: number;
  /** The length of the outage pause, in milliseconds. */
  outagePause: number;
  /** The text of the error after the server refused the key. */
  refused: (status: number, code: string) => string;
}

export const BATCH_DELAY_MS = 5000;
const MAX_RETRIES = 3;
const TURN_OFF = [401, 403, 404, 405];
const RETRY = [408, 500, 502, 503, 504];
/** The most time of one request, for each value of the timeout option. */
const MAX_TIMEOUT_MS = 10_000;
/** The longest Retry-After of a proxy. */
const MAX_WAIT_SECONDS = 3600;
/** A longer timer runs at once. */
const MAX_TIMER_MS = 2_147_483_647;
/** The answer to 100 items is smaller. A longer body is not from Mothtrap. */
export const MAX_ANSWER_BYTES: number = 64 * 1024;

// A change of the system clock must not make a pause longer.
const now = () => performance.now();

/** The option when it is a number that is not negative, else the default. */
export const atLeast = (option: unknown, fallback: number): number =>
  typeof option === "number" && option >= 0 ? option : fallback;

// A timer that does not keep a Node process alive. In a browser, unref does
// not exist and the timer is a usual timer.
export function later(run: () => void, ms: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(run, ms);
  if (!BROWSER) (timer as { unref?: () => void }).unref?.();
  return timer;
}

// A header of the answer by its new name, or by its old name when the answer
// does not have the new name. A server older than Mothtrap v0.5.0 sends only
// the old names Rustybar-Rate-Limits and Rustybar-Protocol.
export function answerHeader(
  headers: { get(name: string): string | null | undefined },
  name: "rate-limits" | "protocol",
): string | null {
  return headers.get(`mothtrap-${name}`) ?? headers.get(`rustybar-${name}`) ?? null;
}

/** The seconds of a Retry-After header: an integer or an HTTP date. */
export function retryAfterSeconds(value: string | null | undefined): number | undefined {
  const text = value?.trim() ?? "";
  if (/^\d+$/.test(text)) return Number(text);
  // Date.parse also reads "-5" and "1.5". An HTTP date starts with a day.
  const time = /^[a-z]{3}/i.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isNaN(time) ? undefined : Math.max(0, (time - Date.now()) / 1000);
}

/** The host of an absolute URL, with no user info and no key. */
function hostOf(url: string | null | undefined): string {
  try {
    return new URL(url as string).host;
  } catch {
    return "";
  }
}

/** Sends with a fetch function. It does not follow a redirect. */
export function fetchSend(
  fetch: typeof globalThis.fetch,
  endpoint: string,
  init?: RequestInit,
): Send {
  return async (body, headers, signal) => {
    const response = await fetch(endpoint, {
      ...init,
      method: "POST",
      body,
      headers,
      signal,
      redirect: "manual",
    });
    return {
      status: response.status,
      header: (name) => response.headers.get(name),
      text: async () => {
        // A fetch function of the app can give an answer with no stream.
        if (!response.body) return response.text();
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let text = "";
        let size = 0;
        while (size <= MAX_ANSWER_BYTES) {
          const { done, value } = await reader.read();
          if (done) return text;
          size += value.length;
          text += decoder.decode(value, { stream: true });
        }
        return "";
      },
    };
  };
}

/** What the transport does after one request. */
export interface Result {
  next: "done" | "split" | "retry" | "drop";
  /** The wait that the server asked for, in seconds. */
  wait?: number | undefined;
  /** The reason of a pause, for the log. A drop with no reason starts no pause. */
  why?: string;
  /** The log line of a batch that the server refused. */
  note?: string;
}

/** The bytes of the items. */
export const sizeOf = (items: Item[]): number => items.reduce((sum, item) => sum + item.size, 0);

export class Transport {
  protected queue: Item[] = [];
  /** The bytes of the queue. */
  protected bytes = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** When the timer sends the queue. */
  private timerAt = 0;
  /** The batch that sends now or waits for a retry. */
  protected held: Item[] = [];
  /** The events of the request that the browser SDK sends when the page goes away. */
  protected away: Item[] = [];
  private busy = false;
  /** True when the queue goes out as soon as the current batch ends. */
  private due = false;
  /** Closes the connection of the request in progress. */
  protected stop: (() => void) | undefined;
  /** Ends the wait before a retry. */
  protected wake: (() => void) | undefined;
  protected retryAt = 0;
  /** The queue waits until this time, because the server asked for it. */
  protected resumeAt = 0;
  /** True while the process ends: a batch gets no retry. */
  protected ending = false;
  protected pausedUntil = 0;
  /** True from the start of a pause until Mothtrap answers again. */
  private probe = false;
  protected blocked: Record<string, number> = {};
  /** Why the SDK sends nothing more, for example because the server refused the key. */
  disabled = "";
  /** True after close(). The SDK takes no event and does no retry. */
  closed = false;
  /** The count of items that the SDK dropped because of a pause, a rate limit or a failed send. */
  dropped = 0;
  /** The count of items that the SDK dropped because of a full queue. */
  overflow = 0;
  /** True after the log line of a full queue, until the queue is empty. */
  private full = false;
  /** The length of the last wait in the log, in seconds. Zero after a good answer. */
  private waitLogged = 0;
  /** Why the last send failed. Empty after a good answer. */
  protected cause = "";
  /** The protocol version of the server, from the last answer. */
  serverProtocol: string | undefined;

  constructor(protected readonly options: TransportOptions) {}

  get endpoint(): string {
    return this.options.endpoint;
  }

  /** True during an outage pause. */
  get paused(): boolean {
    return this.pausedUntil > now();
  }

  /** True when nothing sends and nothing waits to send. */
  get idle(): boolean {
    return !this.busy && !this.waiting;
  }

  isBlocked(type: string): boolean {
    const time = now();
    return (this.blocked[""] ?? 0) > time || (this.blocked[type] ?? 0) > time;
  }

  // True when add() can take an item of this type and size. If not, it counts
  // a dropped item. The client asks before it builds an event, so a dropped
  // event costs almost nothing.
  accepts(type: string, size = 0): boolean {
    if (this.disabled || this.closed) return false;
    if (this.paused || this.isBlocked(type)) {
      this.lose(1);
      return false;
    }
    const { maxQueue, maxQueueBytes } = this.options;
    const count = this.waiting;
    const bytes = this.bytes + sizeOf(this.held) + sizeOf(this.away) + size;
    if (count < maxQueue && bytes <= maxQueueBytes) return true;
    if (!BROWSER) this.overflow++;
    if (!this.full) {
      this.full = true;
      this.tell(`the queue is full (${count} events). The SDK drops the new events.`);
    }
    // A full queue goes out at once.
    this.schedule(0);
    return false;
  }

  /** Why accepts() gives false now, for the option debug. */
  get refusal(): string {
    if (this.paused) return "an outage pause";
    return this.isBlocked("event") ? "a rate limit" : "a full queue";
  }

  /** Counts the lost items. Only Node tells the count. */
  protected lose(count: number): void {
    if (!BROWSER) this.dropped += count;
  }

  /** Writes a log line that starts with the host of Mothtrap. */
  protected tell(text: string): void {
    this.options.warn(`${hostOf(this.endpoint) || "Mothtrap"}: ${text}`);
  }

  /** The count of the items that wait to send, retries included. */
  get waiting(): number {
    return this.queue.length + this.held.length + this.away.length;
  }

  /** Returns false when the SDK dropped the item. */
  add(item: Item): boolean {
    if (!this.accepts(item.type, item.size)) return false;
    this.queue.push(item);
    this.bytes += item.size;
    const { batchItems, batchBytes, maxQueue } = this.options;
    if (this.queue.length >= Math.min(batchItems, maxQueue) || this.bytes >= batchBytes) {
      this.schedule(0);
    } else {
      this.schedule(BATCH_DELAY_MS);
    }
    return true;
  }

  // Sends the queue after this time, or before. A capture always uses a timer:
  // the app can capture with a full stack, and Node 22 can stop the process
  // when code makes a promise on a full stack.
  protected schedule(ms: number): void {
    const at = now() + ms;
    if (this.timer && this.timerAt <= at) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.timer = later(() => this.flushQueue(), ms);
    this.timerAt = at;
  }

  /** Removes the oldest items of the queue that fit in one batch. One item always fits. */
  private take(): Item[] {
    const { batchItems, batchBytes } = this.options;
    let size = 0;
    let count = 0;
    for (const item of this.queue) {
      size += item.size;
      if (count >= batchItems || (count > 0 && size > batchBytes)) break;
      count++;
    }
    return this.remove(0, count);
  }

  protected remove(start: number, count: number): Item[] {
    const items = this.queue.splice(start, count);
    this.bytes -= sizeOf(items);
    return items;
  }

  /** Sends the queue now, or after the batch that sends now. */
  flushQueue(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.disabled || !this.queue.length) return;
    this.due = true;
    // The app can flush with a full stack. The send starts in a microtask,
    // which has an empty stack, so no fault leaves the flag busy on.
    if (!this.busy) void Promise.resolve().then(() => this.run());
  }

  /** Sends one batch after the other. It never rejects. */
  protected async run(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    // The send of a page that goes away can empty the queue at any time.
    while (this.due && this.queue.length) {
      const wait = this.resumeAt - now();
      if (wait > 0) {
        await this.delay(wait);
        if (this.closed) this.drop();
        continue;
      }
      this.held = this.take();
      this.due = this.queue.length > 0;
      try {
        await this.deliver(this.held, true);
      } catch (error) {
        this.options.log(`The transport failed: ${safeText(error)}`);
      }
      this.held = [];
    }
    this.busy = false;
    this.full = false;
  }

  /** Sends a batch until it ends: accepted, dropped, or no retry remains. */
  private async deliver(items: Item[], canSplit: boolean): Promise<void> {
    for (let attempt = 0; !this.disabled && !this.paused; attempt++) {
      const { next, wait, why, note } = await this.request(items, this.options);
      if (next === "done") return;
      if (next === "split" && canSplit && items.length > 1) {
        const half = Math.ceil(items.length / 2);
        await this.deliver(items.slice(0, half), false);
        await this.deliver(items.slice(half), false);
        return;
      }
      if (why) this.cause = why;
      const ends = () => this.closed || (!BROWSER && this.ending);
      if (next === "retry" && attempt < MAX_RETRIES && !this.probe && !ends()) {
        await this.delay(
          1000 * (wait === undefined ? Math.random() * 2 ** attempt : Math.ceil(wait)),
        );
        if (!ends()) continue;
      }
      if (note) this.options.log(note);
      if (why) this.pause(why, wait);
      break;
    }
    this.lose(items.length);
  }

  /** The wait before a retry. wake() ends it. */
  private delay(ms: number): Promise<void> {
    this.retryAt = now() + ms;
    return new Promise((resolve) => {
      const timer = later(resolve, Math.min(ms, MAX_TIMER_MS));
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  protected body(items: Item[]): string {
    const head = JSON.stringify({ sent_at: new Date().toISOString(), sdk: this.options.sdk });
    const list = items.map(
      ({ type, id, json }) => `{"type":"${type}","id":"${id}","data":${json}}`,
    );
    return `${head.slice(0, -1)},"items":[${list.join()}]}`;
  }

  // Sends one request. The time limit covers the connection, the headers and
  // the body of the answer. At the end, the connection is closed in each case.
  protected async request(
    items: Item[],
    { compress, send, timeout }: Pick<TransportOptions, "compress" | "send" | "timeout">,
  ): Promise<Result> {
    const controller = new AbortController();
    let stop: () => void = () => {};
    const stopped = new Promise<undefined>((resolve) => {
      stop = () => {
        controller.abort();
        resolve(undefined);
      };
    });
    this.stop = stop;
    let why = "the request timed out.";
    const timer = later(stop, Math.min(timeout, MAX_TIMEOUT_MS));
    const open = async () => {
      const headers = { ...this.options.headers };
      const text = this.body(items);
      let packed: Body | undefined;
      try {
        // With no compress, the request starts now. A page hide needs this.
        if (compress) packed = await compress(text);
      } catch {
        // Send the text.
      }
      if (packed !== undefined) headers["Content-Encoding"] = "gzip";
      return send(packed ?? text, headers, controller.signal);
    };
    try {
      const answer = await Promise.race([open(), stopped]);
      const result =
        answer && (await this.handle(answer, () => Promise.race([answer.text(), stopped])));
      if (result) return result;
    } catch (error) {
      if (!controller.signal.aborted) {
        const { code, cause } = (error ?? {}) as { code?: string; cause?: { code?: string } };
        why = `the connection failed (${code ?? cause?.code ?? "network error"}).`;
      }
    } finally {
      clearTimeout(timer);
      stop();
    }
    return { next: "retry", why };
  }

  private block(header: string | null): boolean {
    if (!header) return false;
    for (const entry of header.split(",")) {
      const [seconds, types = ""] = entry.trim().split(":");
      const until = now() + Number(seconds) * 1000;
      if (!Number.isFinite(until)) continue;
      for (const type of types === "" ? [""] : types.split(";")) {
        this.blocked[type] = Math.max(this.blocked[type] ?? 0, until);
      }
    }
    return true;
  }

  // Reads the answer. It gives undefined when the body has no end in the time limit.
  private async handle(
    { status, header }: Answer,
    read: () => Promise<string | undefined>,
  ): Promise<Result | undefined> {
    const headers = { get: header };
    if (!BROWSER) this.serverProtocol = answerHeader(headers, "protocol") ?? this.serverProtocol;
    const limited = this.block(answerHeader(headers, "rate-limits"));
    let wait = retryAfterSeconds(header("retry-after"));
    const target = hostOf(header("location"));
    const why = `the server answered ${status || "with a redirect"}${target && ` with a redirect to ${target}`}.`;
    const down = status >= 500 || status === 408;
    const final = !down && status !== 429;
    let json: { items?: unknown; error?: { code?: unknown } | null } | null | undefined;
    // The body of an outage tells nothing, except who asks for a long wait.
    if (final || (wait ?? 0) > MAX_WAIT_SECONDS) {
      let text: string | undefined;
      try {
        text = await read();
      } catch (error) {
        // The connection broke in the body, so the send failed.
        if (final) throw error;
      }
      if (final && text === undefined) return undefined;
      try {
        json = JSON.parse(text ?? "");
      } catch {
        // The body is too long or is not JSON.
      }
    }
    const code = typeof json?.error?.code === "string" ? json.error.code : "";
    if (wait !== undefined && !code) wait = Math.min(wait, MAX_WAIT_SECONDS);
    if (status === 429) {
      wait ??= 60;
      if (!limited) this.blocked[""] = Math.max(this.blocked[""] ?? 0, now() + wait * 1000);
      this.probe = false;
      this.cause = why;
      this.tellWait(status);
      return { next: "retry", wait };
    }
    if (down) return { next: RETRY.includes(status) ? "retry" : "drop", wait, why };
    const refusal = TURN_OFF.includes(status);
    // The page of a proxy, a redirect, or a refusal that is not from Mothtrap.
    if (refusal ? !code : status < 400 && !Array.isArray(json?.items)) {
      return { next: "drop", wait, why: `${why} The answer is not from Mothtrap.` };
    }
    this.probe = false;
    this.cause = status < 400 ? "" : why;
    if (limited) this.tellWait(status);
    else this.waitLogged = 0;
    const note = `The server refused a batch (${status} ${code || "no code"}). The SDK dropped it.`;
    if (status === 413 || code === "too_many_items") return { next: "split", note };
    if (refusal) this.turnOff(status, code);
    else if (status >= 400 && status !== 422) return { next: "drop", note };
    else if (!limited) this.tellRejected(status, code, json?.items);
    return { next: "done" };
  }

  /** Writes one line for each reason why the server refused an item. A rate limit has its own line. */
  private tellRejected(status: number, code: string, items: unknown): void {
    const list = Array.isArray(items) ? items : [];
    const item = list.find((one) => one?.status === "rejected");
    if (!item && status < 400) return;
    const reason = safeText(item?.error?.code ?? (code || "no code"));
    this.options.log(`The server refused an event (${status} ${reason}), so the event is lost.`);
  }

  /** Writes one line for a rate limit. A retry with the same wait writes no line. */
  private tellWait(status: number): void {
    const until = Math.max(this.blocked[""] ?? 0, this.blocked.event ?? 0);
    const seconds = Math.ceil((until - now()) / 1000);
    if (seconds <= this.waitLogged) return;
    this.waitLogged = seconds;
    this.tell(
      `the server answered ${status} with a rate limit. The SDK drops the events and sends nothing for ${seconds} seconds.`,
    );
  }

  /** Drops the items that wait to send. */
  protected drop(): void {
    this.lose(this.remove(0, Infinity).length);
    this.due = false;
  }

  // Turns the transport off after a refusal of the key or the origin: it
  // drops the queue, sends nothing more and logs one error.
  protected turnOff(status: number, code: string): void {
    this.disabled = `the answer ${status} ${code} of the server`;
    this.drop();
    this.options.log(this.options.refused(status, code));
  }

  // Starts an outage pause. The SDK drops the queue and the new events, and
  // opens no connection. After the pause, one request with no retry is the
  // probe. If it fails, a new pause starts.
  private pause(why: string, wait = 0): void {
    const ms = Math.max(this.options.outagePause, wait * 1000);
    this.pausedUntil = Math.max(this.pausedUntil, now() + ms);
    this.probe = true;
    this.drop();
    // At the end of the process, one line gives the cause and the lost events.
    if (!BROWSER && this.ending) return;
    this.tell(
      `${why} The SDK drops the events and sends nothing for ${Math.ceil(ms / 1000)} seconds.`,
    );
  }

  /**
   * Resolves true when nothing waits to send. Resolves false after the
   * timeout, or at once when the next retry comes after the timeout.
   */
  flush(timeoutMs = 5000): Promise<boolean> {
    const end = now() + timeoutMs;
    return new Promise((resolve) => {
      const poll = () => {
        // The app can capture more events during the flush.
        this.flushQueue();
        if (this.idle) resolve(true);
        else if (now() >= end || this.retryAt > end) resolve(false);
        else setTimeout(poll, 20);
      };
      poll();
    });
  }

  /** Takes no more events and does no more retries. The current request can end. */
  close(): void {
    this.closed = true;
    this.wake?.();
  }
}
