// The browser form of the protocol v1 transport (PROTOCOL.md, section 4).
//
// It sends a "simple" request with no preflight: POST, text/plain, the key in
// the query. On page hide it sends with keepalive, and with sendBeacon when
// the browser refuses the keepalive request. core/src/transport.ts has the
// batches, the retries, the rate limits and the outage pause.

import {
  byteLength,
  cutFrames,
  fetchSend,
  type Item,
  later,
  type Result,
  sizeOf,
  Transport,
  type TransportOptions,
} from "@mothtrap/core";

export { answerHeader, retryAfterSeconds } from "@mothtrap/core";

const TEXT = "text/plain;charset=UTF-8";
// A browser gives 64 KiB to all the keepalive requests and beacons of a page
// that have no answer. The SDK takes less than half, for a short time, so that
// the app can always send its own beacon.
const KEEPALIVE_BYTES = 30 * 1024;
const KEEPALIVE_TIMEOUT_MS = 3000;

const FIXES: Record<string, string> = {
  origin_not_allowed: "Add it to the allowed origins on the Keys page.",
  unknown_version: "The server is older than v0.4.0.",
};

function refused(status: number, code: string): string {
  const what = code === "origin_not_allowed" ? `the origin ${location.origin}` : "the key";
  return `The server refused ${what} (${status} ${code || "no code"}). The SDK sends nothing more. ${FIXES[code] ?? "Copy the current browser key from the Keys page."}`;
}

function gzip(body: string): Promise<ArrayBuffer> {
  const stream = new Response(body).body!.pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

/**
 * The event as it is, or its light form when it is too large or when the queue is
 * crowded. The light form has only the data of the app and 10 frames for each
 * exception. If it is still too large, it loses its oldest breadcrumbs, and half of
 * the space stays free for older events. Returns undefined when the event does not
 * fit with no breadcrumbs.
 */
function fit(item: Item, space: number, crowded: boolean): Item | undefined {
  if (item.size <= space && !crowded) return item;
  // A copy. The app can change its own objects after the capture.
  const event = JSON.parse(item.json);
  item.lighten?.(event);
  cutFrames(event, 10);
  const make = (): Item => {
    const json = JSON.stringify(event);
    return { ...item, json, size: byteLength(json) };
  };
  const light = make();
  if (light.size <= space) return light;
  const all: unknown[] = [].concat(event.breadcrumbs ?? []);
  event.breadcrumbs = [];
  let left = space - make().size;
  if (left < 0) return undefined;
  while (all.length) {
    const crumb = all.pop();
    left -= byteLength(JSON.stringify(crumb)) + 1;
    if (left < space / 2) break;
    event.breadcrumbs.unshift(crumb);
  }
  return make();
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
  /** What the open keepalive requests leave free. The rest is for the envelope of the body. */
  private space = KEEPALIVE_BYTES - 1024;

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
   * Sends the newest events in one keepalive request. The page can stay open,
   * for example after a change of the tab. So the other events stay in the
   * queue. After a failed send, the events go back to the queue, and the usual
   * sender applies its retries. This send never starts a pause. A browser can
   * hide a page with more than one event, so more than one request can be open.
   */
  private async sendKeepalive(): Promise<void> {
    if (this.disabled || this.paused || this.isBlocked("event")) return;
    if (this.resumeAt > performance.now()) return;
    let result: Result | undefined;
    let beacon: boolean | undefined;
    // The events of this request, and the same events in the form that fits.
    const moved: Item[] = [];
    const items: Item[] = [];
    const crowded = sizeOf(this.queue) + 100 * this.queue.length > this.space;
    try {
      for (let n = this.queue.length; n-- && items.length < 100; ) {
        const item = fit(this.queue[n]!, this.space - 100, crowded);
        if (!item) continue;
        items.unshift(item);
        this.space -= item.size + 100;
        moved.unshift(...this.remove(n, 1));
        this.away.push(moved[0]!);
      }
      if (!items.length) return;
      const send = fetchSend(this.browser.fetch, this.endpoint, { ...SIMPLE, keepalive: true });
      result = await this.request(items, {
        timeout: KEEPALIVE_TIMEOUT_MS,
        send: async (body, headers, signal) => {
          try {
            return await send(body, headers, signal);
          } catch (error) {
            // The browser can refuse a keepalive request, for example when the
            // app uses the keepalive quota. Then send with sendBeacon.
            beacon =
              !signal.aborted &&
              navigator.sendBeacon?.(this.endpoint, new Blob([body as string], { type: TEXT }));
            throw error;
          }
        },
      });
    } catch {
      // The stack of the app is full.
    }
    // The result of a beacon is not known. If the page lives after one second,
    // send the events again. The server stores each id one time. In a page that
    // closes, this timer never runs. The wait also gives an empty stack.
    await (beacon && new Promise<void>((resolve) => later(resolve, 1000)));
    this.space += sizeOf(items) + 100 * items.length;
    this.away = this.away.filter((item) => !moved.includes(item));
    if (result?.next === "done") return;
    if (this.disabled || this.paused || this.closed) {
      this.lose(moved.length);
      return;
    }
    this.queue.unshift(...moved);
    this.bytes += sizeOf(moved);
    if (result?.wait) this.resumeAt = performance.now() + result.wait * 1000;
    this.schedule(Math.random() * 1000);
  }
}
