// The browser form of the protocol v1 transport (PROTOCOL.md, section 4).
//
// It sends a "simple" request with no preflight: POST, text/plain, the key in
// the query. On page hide it sends with keepalive, and with sendBeacon when
// the browser refuses the keepalive request. core/src/transport.ts has the
// batches, the retries and the rate limits.

import { byteLength, errorCode, type Item, Transport } from "@mothtrap/core";
import type { SdkInfo } from "./types";

export { answerHeader, retryAfterSeconds } from "@mothtrap/core";

const KEEPALIVE_BYTES = 60 * 1024;
const TURN_OFF = [401, 403, 404, 405];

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

export interface BrowserTransportOptions {
  url: string;
  key: string;
  sdk: SdkInfo;
  timeout: number;
  compress: boolean;
  fetch: typeof fetch;
  log: (message: string) => void;
}

export class BrowserTransport extends Transport {
  constructor(options: BrowserTransportOptions) {
    const key = encodeURIComponent(options.key);
    super({
      endpoint: `${options.url.replace(/\/+$/, "")}/api/ingest/v1/batch?key=${key}&protocol=1.3`,
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      init: { credentials: "omit", mode: "cors" },
      ...(options.compress && typeof CompressionStream !== "undefined" ? { compress: gzip } : {}),
      sdk: options.sdk,
      timeout: options.timeout,
      fetch: options.fetch,
      log: options.log,
      batchItems: 20,
      refused,
    });
  }

  /** Sends the queue now. With keepalive, the request outlives the page. */
  override flushQueue(keepalive = false): void {
    if (!keepalive) {
      super.flushQueue();
      return;
    }
    const items = this.take();
    if (items.length > 0 && !this.disabled) this.sendKeepalive(items);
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
          headers: this.options.headers,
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
}
