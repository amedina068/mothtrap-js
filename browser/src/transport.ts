// The browser form of the protocol v1 transport (PROTOCOL.md, section 4).
//
// It sends a "simple" request with no preflight: POST, text/plain, the key in
// the query. On page hide it sends with keepalive, and with sendBeacon when
// the browser refuses the keepalive request. core/src/transport.ts has the
// batches, the retries, the rate limits and the outage pause.

import { fetchSend, Transport, type TransportOptions } from "@mothtrap/core";

export { answerHeader, retryAfterSeconds } from "@mothtrap/core";

const TEXT = "text/plain;charset=UTF-8";
// A browser gives 64 KiB to all the keepalive requests and beacons of a page
// that have no answer. The SDK takes less than half, for a short time, so that
// the app can always send its own beacon.
const KEEPALIVE_BYTES = 30 * 1024;
const KEEPALIVE_TIMEOUT_MS = 3000;

function refused(status: number, code: string): string {
  if (code === "origin_not_allowed") {
    const origin = globalThis.location?.origin;
    const page = origin ? `the origin ${origin}` : "the origin of this page";
    return `The server refused ${page} (${status} ${code}). The SDK sends nothing more. Add this origin to the allowed origins of the browser key on the Keys page of Mothtrap.`;
  }
  const fix =
    code === "server_key_in_browser"
      ? " Use the browser key (mtp_ or rbp_) in the front end, not the server key."
      : code === "unknown_version"
        ? " The server is older than v0.4.0."
        : " Copy the current browser key from the Keys page of the project.";
  return `The server refused the key (${status} ${code || "no code"}). The SDK sends nothing more.${fix}`;
}

function gzip(body: string): Promise<ArrayBuffer> {
  const stream = new Response(body).body!.pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export interface BrowserTransportOptions
  extends Pick<
    TransportOptions,
    "sdk" | "timeout" | "log" | "warn" | "maxQueue" | "maxQueueBytes" | "outagePause"
  > {
  url: string;
  key: string;
  compress: boolean;
  fetch: typeof fetch;
}

const SIMPLE: RequestInit = { credentials: "omit", mode: "cors" };

export class BrowserTransport extends Transport {
  /** True while a keepalive request has no answer. */
  private leaving = false;

  constructor(private readonly browser: BrowserTransportOptions) {
    const { url, key, compress, fetch, ...options } = browser;
    const endpoint = `${url.replace(/\/+$/, "")}/api/ingest/v1/batch?key=${encodeURIComponent(key)}&protocol=1.3`;
    super({
      ...options,
      endpoint,
      headers: { "Content-Type": TEXT },
      send: fetchSend(fetch, endpoint, SIMPLE),
      ...(compress && typeof CompressionStream !== "undefined" ? { compress: gzip } : {}),
      batchItems: 20,
      batchBytes: 1024 * 1024,
      refused,
    });
  }

  /** Sends the queue now. With keepalive, the request outlives the page. */
  override flushQueue(keepalive = false): void {
    if (keepalive) void this.sendKeepalive();
    else super.flushQueue();
  }

  /**
   * Sends the newest events that fit in KEEPALIVE_BYTES, in one request. The
   * other events stay in the queue, because the page can stay open.
   */
  private async sendKeepalive(): Promise<void> {
    if (this.disabled || this.paused || this.leaving || this.isBlocked("event")) return;
    const items = this.newest(KEEPALIVE_BYTES);
    if (!items.length) return;
    this.leaving = true;
    try {
      let refused = false;
      const { fetch } = this.browser;
      const send = fetchSend(fetch, this.endpoint, { ...SIMPLE, keepalive: true });
      const result = await this.request(items, {
        timeout: KEEPALIVE_TIMEOUT_MS,
        send: async (body, headers, signal) => {
          try {
            return await send(body, headers, signal);
          } catch (error) {
            // The browser can refuse a keepalive request, for example when the
            // app uses the keepalive quota. Then send with sendBeacon.
            if (!signal.aborted) {
              refused = true;
              navigator.sendBeacon?.(this.endpoint, new Blob([body as string], { type: TEXT }));
            }
            throw error;
          }
        },
      });
      // A refusal of the browser is not an outage of the server.
      if (result.next !== "done" && result.why && !refused) this.pause(result.why, result.wait);
    } catch {
      // The stack of the app is full.
    } finally {
      this.leaving = false;
    }
  }
}
