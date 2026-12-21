// The transport of protocol v1 (PROTOCOL.md, sections 2 to 7).
//
// It batches items, obeys Retry-After and Mothtrap-Rate-Limits, retries 3
// times with full jitter, splits a batch one time on 413, and turns itself off
// when the server refuses the key. Each SDK gives the form of the request: the
// browser SDK puts the key in the query, the Node SDK puts the key in the
// Authorization header.

import { byteLength } from "./serialize";
import type { MothtrapEvent, SdkInfo } from "./types";

/** A request body, for example a string or bytes. */
export type Body = NonNullable<RequestInit["body"]>;

export interface Item {
  type: string;
  id: string;
  data: MothtrapEvent;
}

interface Batch {
  items: Item[];
  attempt: number;
  split: boolean;
}

export interface TransportOptions {
  /** The URL of the batch endpoint. */
  endpoint: string;
  /** The headers of each request. */
  headers: Record<string, string>;
  /** More fields for fetch, for example credentials. */
  init?: RequestInit;
  /** Compresses a body with gzip. Returns undefined to send the body as it is. */
  compress?: (body: string) => Promise<Body | undefined>;
  sdk: SdkInfo;
  timeout: number;
  fetch: typeof fetch;
  log: (message: string) => void;
  /** Sends the queue when it has this count of items. */
  batchItems: number;
  /** Sends the queue when its JSON has this count of bytes. Default: no limit. */
  batchBytes?: number;
  /** Drops a new item when this count of items waits to send. Default: no limit. */
  maxQueue?: number;
  /** The text of the error after the server refused the key. */
  refused: (status: number, code: string) => string;
}

const BATCH_DELAY_MS = 5000;
const MAX_RETRIES = 3;
const TURN_OFF = [401, 403, 404, 405];
const RETRY = [408, 500, 502, 503, 504];
// setTimeout runs a delay of more than 2^31-1 ms at once. Wait one hour at most.
const MAX_WAIT_SECONDS = 3600;

const now = () => Date.now();

/**
 * A timer that does not keep a Node process alive. In a browser, unref does
 * not exist and the timer is a usual timer.
 */
function later(run: () => void, ms: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(run, ms);
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

/**
 * A header of the answer by its new name, or by its old name when the answer
 * does not have the new name. A server older than Mothtrap v0.5.0 sends only
 * the old names Rustybar-Rate-Limits and Rustybar-Protocol.
 */
export function answerHeader(headers: Headers, name: "rate-limits" | "protocol"): string | null {
  return headers.get(`mothtrap-${name}`) ?? headers.get(`rustybar-${name}`);
}

export function retryAfterSeconds(value: string | null): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value.trim());
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, (date - now()) / 1000);
}

/** The error code of the answer, or "" when the answer is not JSON from a Mothtrap server. */
export async function errorCode(response: Response): Promise<string> {
  try {
    return ((await response.json()) as { error?: { code?: string } }).error?.code ?? "";
  } catch {
    return "";
  }
}

export class Transport {
  private queue: Item[] = [];
  private bytes = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending = 0;
  /** The items of the batches that did not end: they send, or they wait for a retry. */
  private held = 0;
  private blocked: Record<string, number> = {};
  /** True after the server refused the key or the origin. The SDK sends nothing more. */
  disabled = false;
  /** True after close(). Scheduled retries do not send. */
  closed = false;
  /** The count of items that the SDK dropped because of a rate limit or a full queue. */
  dropped = 0;
  /** The protocol version of the server, from the last answer. */
  serverProtocol: string | undefined;

  constructor(protected readonly options: TransportOptions) {}

  get endpoint(): string {
    return this.options.endpoint;
  }

  isBlocked(type: string): boolean {
    const time = now();
    return (this.blocked[""] ?? 0) > time || (this.blocked[type] ?? 0) > time;
  }

  add(item: Item): void {
    if (this.disabled) return;
    const { maxQueue = Infinity, batchBytes } = this.options;
    if (this.isBlocked(item.type) || this.queue.length + this.held >= maxQueue) {
      this.dropped++;
      return;
    }
    this.queue.push(item);
    if (batchBytes) this.bytes += byteLength(JSON.stringify(item.data));
    if (this.queue.length >= this.options.batchItems || (batchBytes && this.bytes >= batchBytes)) {
      this.flushQueue();
    } else {
      this.timer ??= later(() => this.flushQueue(), BATCH_DELAY_MS);
    }
  }

  /** Clears the batch timer and returns the items that wait to send. */
  protected take(): Item[] {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.bytes = 0;
    return this.queue.splice(0);
  }

  /** Sends the queue now. */
  flushQueue(): void {
    const items = this.take();
    if (items.length === 0 || this.disabled) return;
    this.held += items.length;
    void this.send({ items, attempt: 0, split: true });
  }

  /** Resolves true when nothing waits to send, or false after the timeout. */
  flush(timeoutMs = 5000): Promise<boolean> {
    this.flushQueue();
    const end = now() + timeoutMs;
    return new Promise((resolve) => {
      const poll = () => {
        if (this.pending === 0 && this.queue.length === 0) resolve(true);
        else if (now() >= end) resolve(false);
        else setTimeout(poll, 20);
      };
      poll();
    });
  }

  protected body(items: Item[]): string {
    return JSON.stringify({ sent_at: new Date().toISOString(), sdk: this.options.sdk, items });
  }

  private end(batch: Batch): void {
    this.held -= batch.items.length;
  }

  private async send(batch: Batch): Promise<void> {
    if (this.disabled || this.closed) {
      this.end(batch);
      return;
    }
    this.pending++;
    try {
      const headers = { ...this.options.headers };
      const text = this.body(batch.items);
      let body: Body = text;
      const compressed = await this.options.compress?.(text);
      if (compressed !== undefined) {
        body = compressed;
        headers["Content-Encoding"] = "gzip";
      }
      let response: Response;
      const controller = typeof AbortController !== "undefined" ? new AbortController() : undefined;
      const timer = setTimeout(() => controller?.abort(), this.options.timeout);
      try {
        response = await this.options.fetch(this.endpoint, {
          ...this.options.init,
          method: "POST",
          body,
          headers,
          ...(controller ? { signal: controller.signal } : {}),
        });
      } catch {
        this.retry(batch, undefined);
        return;
      } finally {
        clearTimeout(timer);
      }
      await this.handle(batch, response);
    } catch (error) {
      this.end(batch);
      this.options.log(`The transport failed: ${String(error)}`);
    } finally {
      this.pending--;
    }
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

  private async handle(batch: Batch, response: Response): Promise<void> {
    const status = response.status;
    this.serverProtocol = answerHeader(response.headers, "protocol") ?? this.serverProtocol;
    const limited = this.block(answerHeader(response.headers, "rate-limits"));
    if (status === 202 || status === 422) {
      this.end(batch);
      return;
    }
    const wait = retryAfterSeconds(response.headers.get("retry-after"));
    if (status === 429) {
      if (!limited) this.blocked[""] = now() + (wait ?? 60) * 1000;
      this.retry(batch, wait ?? 60);
      return;
    }
    if (RETRY.includes(status)) {
      this.retry(batch, wait);
      return;
    }
    const code = await errorCode(response);
    if ((status === 413 || code === "too_many_items") && batch.split && batch.items.length > 1) {
      // Each half ends on its own, so the batch does not end here.
      const half = Math.ceil(batch.items.length / 2);
      void this.send({ items: batch.items.slice(0, half), attempt: 0, split: false });
      void this.send({ items: batch.items.slice(half), attempt: 0, split: false });
      return;
    }
    this.end(batch);
    if (TURN_OFF.includes(status)) {
      this.turnOff(status, code);
      return;
    }
    this.options.log(
      `The server refused a batch (${status} ${code || "no code"}). The SDK dropped it.`,
    );
  }

  /**
   * Turns the transport off after a refusal of the key or the origin: it
   * drops the queue, sends nothing more and logs one error.
   */
  protected turnOff(status: number, code: string): void {
    this.disabled = true;
    this.take();
    this.options.log(this.options.refused(status, code));
  }

  private retry(batch: Batch, waitSeconds: number | undefined): void {
    if (batch.attempt >= MAX_RETRIES || this.disabled) {
      this.end(batch);
      return;
    }
    const attempt = batch.attempt + 1;
    const delay =
      waitSeconds !== undefined
        ? Math.min(waitSeconds, MAX_WAIT_SECONDS) * 1000
        : Math.random() * Math.min(60_000, 1000 * 2 ** (attempt - 1));
    this.pending++;
    later(() => {
      this.pending--;
      void this.send({ ...batch, attempt });
    }, delay);
  }
}
