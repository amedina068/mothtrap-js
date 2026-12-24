import {
  atLeast,
  BaseClient,
  compact,
  cutString,
  type ExceptionValue,
  type Frame,
  keyProblem,
  matches,
  type RequestData,
} from "@mothtrap/core";
import { cleanUrl, instrument, isWrapper } from "./breadcrumbs";
import { BrowserTransport } from "./transport";
import type { BreadcrumbOptions, Options } from "./types";
import { SDK_VERSION } from "./version";

/** A server key is a secret: mts_, or rbs_ from a server older than Mothtrap v0.5.0. */
export function isServerKey(key: unknown): boolean {
  return /^(mts|rbs)_/.test(String(key));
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

export class Client extends BaseClient<Options> {
  declare readonly transport: BrowserTransport;
  protected readonly platform: string = "javascript";

  constructor(options: Options) {
    super(
      options,
      (log, warn) =>
        new BrowserTransport({
          url: options.url,
          // A key with a problem never goes out. See below.
          key: keyProblem(options.key) ? "" : options.key,
          sdk: options.sdk ?? {
            name: "mothtrap.javascript.browser",
            version: SDK_VERSION,
            packages: [{ name: "npm:@mothtrap/browser", version: SDK_VERSION }],
          },
          timeout: atLeast(options.timeout, 10_000),
          maxQueue: atLeast(options.maxQueueSize, 100),
          maxQueueBytes: atLeast(options.maxQueueBytes, 2 * 1024 * 1024),
          outagePause: atLeast(options.outagePause, 60_000),
          compress: options.compress ?? false,
          fetch: options.fetch ?? globalThis.fetch.bind(globalThis),
          log,
          warn,
        }),
    );
    // A server key is a secret. Send nothing, so that the key does not go
    // into the query string and the server logs.
    const problem = keyProblem(options.key);
    if (problem) {
      this.transport.disabled = true;
      this.warn(problem);
    } else if (isServerKey(options.key)) {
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
    const { breadcrumbs } = this.options;
    if (breadcrumbs !== false) {
      this.cleanups.push(
        instrument(
          (crumb) => this.addBreadcrumb(crumb),
          { ...(breadcrumbs as BreadcrumbOptions) },
          (url) => url.startsWith(own) && url.includes("/api/ingest/"),
          this.options.scrub !== false,
        ),
      );
    }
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

  // A failed fetch has the wrapper of the SDK as its newest frame. Remove it,
  // so that allowUrls and denyUrls look at the code of the app.
  protected override prepare(exceptions: ExceptionValue[]): void {
    for (const exception of exceptions) {
      const { frames } = exception;
      if (frames) exception.frames = frames.filter((frame) => !isWrapper(frame));
    }
  }

  protected override keep(top: Frame | undefined): boolean {
    const url = top?.abs_path ?? "";
    if (url && matches(url, this.options.denyUrls)) return false;
    return !(url && this.options.allowUrls?.length && !matches(url, this.options.allowUrls));
  }

  protected override maxEvents(): number {
    return this.options.maxEventsPerPage ?? 100;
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
