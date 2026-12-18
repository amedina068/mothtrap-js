// The transport of protocol v1 for browsers (PROTOCOL.md, sections 2 to 7).
//
// It sends a "simple" request with no preflight: POST, text/plain, the key in
// the query. It batches items (20 items or 5 seconds), sends on page hide with
// keepalive, obeys Retry-After and Mothtrap-Rate-Limits, retries 3 times with
// full jitter, splits a batch one time on 413, and turns itself off when the
// server refuses the key or the origin of the page.

import { byteLength } from "./serialize";
import type { MothtrapEvent, SdkInfo } from "./types";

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
  url: string;
  key: string;
  sdk: SdkInfo;
  timeout: number;
  compress: boolean;
  fetch: typeof fetch;
  log: (message: string) => void;
}

const MAX_BATCH_ITEMS = 20;
const BATCH_DELAY_MS = 5000;
const MAX_RETRIES = 3;
const KEEPALIVE_BYTES = 60 * 1024;
const TURN_OFF = [401, 403, 404, 405];
const RETRY = [408, 500, 502, 503, 504];
// setTimeout runs a delay of more than 2^31-1 ms at once. Wait one hour at most.
const MAX_WAIT_SECONDS = 3600;

const now = () => Date.now();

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
async function errorCode(response: Response): Promise<string> {
  try {
    return ((await response.json()) as { error?: { code?: string } }).error?.code ?? "";
  } catch {
    return "";
  }
}

export class Transport {
  private queue: Item[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending = 0;
  private blocked: Record<string, number> = {};
  /** True after the server refused the key or the origin. The SDK sends nothing more. */
  disabled = false;
  /** True after close(). Scheduled retries do not send. */
  closed = false;
  /** The count of items that the SDK dropped because of a rate limit. */
  dropped = 0;
  /** The protocol version of the server, from the last answer. */
  serverProtocol: string | undefined;

  constructor(private readonly options: TransportOptions) {}

  get endpoint(): string {
    const key = encodeURIComponent(this.options.key);
    return `${this.options.url.replace(/\/+$/, "")}/api/ingest/v1/batch?key=${key}&protocol=1.1`;
  }

  isBlocked(type: string): boolean {
    const time = now();
    return (this.blocked[""] ?? 0) > time || (this.blocked[type] ?? 0) > time;
  }

  add(item: Item): void {
    if (this.disabled) return;
    if (this.isBlocked(item.type)) {
      this.dropped++;
      return;
    }
    this.queue.push(item);
    if (this.queue.length >= MAX_BATCH_ITEMS) this.flushQueue();
    else this.timer ??= setTimeout(() => this.flushQueue(), BATCH_DELAY_MS);
  }

  /** Sends the queue now. With keepalive, the request outlives the page. */
  flushQueue(keepalive = false): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const items = this.queue.splice(0);
    if (items.length === 0 || this.disabled) return;
    if (keepalive) this.sendKeepalive(items);
    else void this.send({ items, attempt: 0, split: true });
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

  private body(items: Item[]): string {
    return JSON.stringify({ sent_at: new Date().toISOString(), sdk: this.options.sdk, items });
  }

  private sendKeepalive(items: Item[]): void {
    // The browser limits the keepalive bodies of a page to 64 KiB. Drop the
    // oldest items until the body is 60 KiB or less.
    let body = this.body(items);
    while (items.length > 1 && byteLength(body) > KEEPALIVE_BYTES) {
      items.shift();
      body = this.body(items);
    }
    if (byteLength(body) > KEEPALIVE_BYTES) return;
    // The browser can refuse a keepalive request at once or later, for
    // example when the keepalive quota is full. Then send with sendBeacon.
    const beacon = () => {
      try {
        navigator.sendBeacon?.(
          this.endpoint,
          new Blob([body], { type: "text/plain;charset=UTF-8" }),
        );
      } catch {
        // Nothing more to do on page hide.
      }
    };
    // sendBeacon gives no answer. A keepalive fetch can give an answer, for
    // example after visibilitychange when the page stays open. Then a refusal
    // of the key or the origin turns the transport off.
    try {
      void this.options
        .fetch(this.endpoint, {
          method: "POST",
          body,
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
          credentials: "omit",
          mode: "cors",
          keepalive: true,
        })
        .then((response) => this.readKeepalive(response), beacon);
    } catch {
      beacon();
    }
  }

  private async readKeepalive(response: Response): Promise<void> {
    try {
      if (TURN_OFF.includes(response.status)) {
        this.turnOff(response.status, await errorCode(response));
      }
    } catch (error) {
      this.options.log(`The transport failed: ${String(error)}`);
    }
  }

  private async send(batch: Batch): Promise<void> {
    if (this.disabled || this.closed) return;
    this.pending++;
    try {
      const headers: Record<string, string> = { "Content-Type": "text/plain;charset=UTF-8" };
      let body: BodyInit = this.body(batch.items);
      if (this.options.compress && typeof CompressionStream !== "undefined") {
        const stream = new Response(body).body!.pipeThrough(new CompressionStream("gzip"));
        body = await new Response(stream).arrayBuffer();
        headers["Content-Encoding"] = "gzip";
      }
      let response: Response;
      const controller = typeof AbortController !== "undefined" ? new AbortController() : undefined;
      const timer = setTimeout(() => controller?.abort(), this.options.timeout);
      try {
        response = await this.options.fetch(this.endpoint, {
          method: "POST",
          body,
          headers,
          credentials: "omit",
          mode: "cors",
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
    if (status === 202 || status === 422) return;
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
      const half = Math.ceil(batch.items.length / 2);
      void this.send({ items: batch.items.slice(0, half), attempt: 0, split: false });
      void this.send({ items: batch.items.slice(half), attempt: 0, split: false });
      return;
    }
    if (TURN_OFF.includes(status)) {
      this.turnOff(status, code);
      return;
    }
    this.options.log(
      `The server refused a batch (${status} ${code || "no code"}). The SDK dropped it.`,
    );
  }

  /**
   * Turns the transport off for this page after a refusal of the key or the
   * origin: it drops the queue, sends nothing more and logs one error.
   */
  private turnOff(status: number, code: string): void {
    this.disabled = true;
    this.queue = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (code === "origin_not_allowed") {
      const origin = globalThis.location?.origin;
      const page = origin ? `the origin ${origin}` : "the origin of this page";
      this.options.log(
        `The server refused ${page} (${status} ${code}). The SDK sends nothing more. Add this origin to the allowed origins of the browser key on the Keys page of Mothtrap.`,
      );
      return;
    }
    const fix =
      code === "server_key_in_browser"
        ? " Use the browser key (mtp_ or rbp_) in the front end, not the server key."
        : code === "unknown_version"
          ? " The server is older than v0.4.0."
          : " Copy the current browser key from the Keys page of the project.";
    this.options.log(
      `The server refused the key (${status} ${code || "no code"}). The SDK sends nothing more.${fix}`,
    );
  }

  private retry(batch: Batch, waitSeconds: number | undefined): void {
    if (batch.attempt >= MAX_RETRIES || this.disabled) return;
    const attempt = batch.attempt + 1;
    const delay =
      waitSeconds !== undefined
        ? Math.min(waitSeconds, MAX_WAIT_SECONDS) * 1000
        : Math.random() * Math.min(60_000, 1000 * 2 ** (attempt - 1));
    this.pending++;
    setTimeout(() => {
      this.pending--;
      void this.send({ ...batch, attempt });
    }, delay);
  }
}
