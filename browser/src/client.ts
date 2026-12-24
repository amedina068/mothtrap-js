import {
  atLeast,
  BaseClient,
  compact,
  cutString,
  type ExceptionValue,
  keyProblem,
  type RequestData,
} from "@mothtrap/core";
import { cleanUrl, instrument, isWrapper } from "./breadcrumbs";
import { BrowserTransport } from "./transport";
import type { BreadcrumbOptions, Options } from "./types";
import { SDK_VERSION } from "./version";

/** A server key is a secret: mts_, or rbs_ from a server older than Mothtrap v0.5.0. */
export function isServerKey(key: unknown): boolean {
  return /^(mts|rbs)_/.test(key as string);
}

/** The URL of a browser extension. Safari hides the URL of its extensions. */
const EXTENSION = /^([\w-]+-extension|webkit-masked-url):/;

function browserContext(): Record<string, unknown> | undefined {
  const data = (
    navigator as Navigator & { userAgentData?: { brands?: { brand: string; version: string }[] } }
  ).userAgentData;
  const brands = data?.brands?.filter((entry) => !/not.?a.?brand/i.test(entry.brand));
  const brand = brands?.find((entry) => !/chromium/i.test(entry.brand)) ?? brands?.[0];
  return brand ? { name: brand.brand, version: brand.version } : undefined;
}

export class Client extends BaseClient<Options> {
  declare readonly transport: BrowserTransport;
  protected readonly platform: string = "javascript";

  constructor(options: Options) {
    super(
      options,
      (log, warn) =>
        new BrowserTransport({
          url: String(options.url),
          // A key with a problem never goes out. See below.
          key: keyProblem(options.key) ? "" : options.key,
          sdk: options.sdk?.name
            ? options.sdk
            : {
                name: "mothtrap.javascript.browser",
                version: SDK_VERSION,
                packages: [{ name: "npm:@mothtrap/browser", version: SDK_VERSION }],
              },
          timeout: atLeast(options.timeout, 10_000),
          maxQueue: atLeast(options.maxQueueSize, 100),
          maxQueueBytes: atLeast(options.maxQueueBytes, 2 * 1024 * 1024),
          outagePause: atLeast(options.outagePause, 60_000),
          compress: options.compress ?? false,
          fetch:
            typeof options.fetch === "function" ? options.fetch : globalThis.fetch.bind(globalThis),
          log,
          warn,
        }),
    );
    // A server key is a secret. Send nothing, so that the key does not go
    // into the query string and the server logs.
    const problem = keyProblem(options.key);
    if (problem) {
      this.transport.disabled = "the key";
      this.warn(problem);
    } else if (isServerKey(options.key)) {
      this.transport.disabled = "the key";
      this.warn(
        "The key is a server key (mts_), so the SDK sends nothing. Use the browser key (mtp_), and rotate the server key.",
      );
    }
  }

  /** Installs the global handlers and the breadcrumbs. */
  install(): void {
    if (this.transport.disabled) return;
    this.raiseStackLimit(50);
    const own = cleanUrl(this.options.url).replace(/\/+$/, "");
    const { breadcrumbs } = this.options;
    if (breadcrumbs !== false) {
      this.cleanups.push(
        instrument(
          (crumb) => this.addBreadcrumb(crumb),
          { ...(breadcrumbs as BreadcrumbOptions) },
          (url) => url.startsWith(own) && url.includes("/api/ingest/"),
          this.rule,
        ),
      );
    }
    const on = (target: EventTarget, type: string, handler: (event: any) => void) => {
      target.addEventListener(type, handler);
      this.cleanups.push(() => target.removeEventListener(type, handler));
    };
    if (this.options.globalHandlers !== false) {
      on(window, "error", ({ error, message, filename, lineno, colno }: ErrorEvent) => {
        const stack = `Error\n    at ${filename || "<anonymous>"}:${lineno || 0}:${colno || 0}`;
        this.captureException(
          error ?? Object.assign(new Error(message || "Unknown error"), { stack }),
          // A thrown value that is not an Error has no stack of its own.
          { mechanism: { type: "onerror", handled: false }, stack: filename && stack },
        );
      });
      on(window, "unhandledrejection", ({ reason }: PromiseRejectionEvent) => {
        this.captureException(reason, {
          mechanism: { type: "onunhandledrejection", handled: false },
        });
      });
    }
    const onHide = () => this.transport.flushQueue(true);
    on(window, "pagehide", onHide);
    on(document, "visibilitychange", () => {
      if (document.visibilityState === "hidden") onHide();
    });
  }

  // A failed fetch has the wrapper of the SDK as its newest frame. Remove it,
  // so that allowUrls and denyUrls look at the code of the app.
  protected override prepare(exceptions: ExceptionValue[]): void {
    for (const exception of exceptions) {
      const { frames } = exception;
      if (frames) exception.frames = frames.filter((frame) => !isWrapper(frame));
    }
  }

  protected override filter([error]: ExceptionValue[]): string | undefined {
    const { allowUrls, defaultIgnores } = this.options;
    const { message = "", frames = [] } = error as ExceptionValue;
    // A frame of the browser, for example JSON.parse, has no URL.
    const urls = frames.flatMap(({ abs_path: at }) => (at && at[0] !== "<" ? at : []));
    const url = urls[0];
    if (
      defaultIgnores !== false &&
      (/^ResizeObserver loop/.test(message) ||
        (!url && /^Script error\.?$/.test(message)) ||
        // An extension can wrap a function that the app calls. The SDK can also run in
        // a page of an extension.
        (url && urls.every((at) => EXTENSION.test(at)) && !EXTENSION.test(location.protocol)))
    )
      return "defaultIgnores";
    if (!url) return undefined;
    if (this.matches("denyUrls", () => url)) return "denyUrls";
    return allowUrls?.length && !this.matches("allowUrls", () => url) ? "allowUrls" : undefined;
  }

  protected override maxEvents(): number {
    return atLeast(this.options.maxEventsPerPage, 100);
  }

  protected contexts(): Record<string, Record<string, unknown>> {
    const browser = browserContext();
    return browser ? { browser, runtime: browser } : { runtime: { name: "browser" } };
  }

  protected request(): RequestData {
    return {
      url: cutString(location.origin + location.pathname, 2048),
      headers: compact({
        "User-Agent": navigator.userAgent,
        Referer: document.referrer ? cleanUrl(document.referrer) : undefined,
      } as Record<string, string>),
    };
  }
}
