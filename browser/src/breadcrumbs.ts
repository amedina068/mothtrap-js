// Automatic breadcrumbs: console, fetch, XMLHttpRequest, navigation, clicks.
// Each patch keeps the function of the app and calls it.

import { cutString, isSensitiveKey, normalize } from "@mothtrap/core";
import type { Breadcrumb, BreadcrumbOptions, ConsoleLevel, Level } from "./types";

type Add = (breadcrumb: Breadcrumb) => void;

const CONSOLE_LEVELS: Record<ConsoleLevel, Level> = {
  debug: "debug",
  info: "info",
  log: "info",
  warn: "warning",
  error: "error",
};

/** One console argument as text. Objects get the budget and the scrub first. */
function text(value: unknown, scrub: boolean): string {
  if (typeof value === "string") return cutString(value);
  if (value instanceof Error) return cutString(`${value.name}: ${value.message}`);
  try {
    return JSON.stringify(normalize(value, scrub, true)) ?? String(value);
  } catch {
    return "[Unserializable]";
  }
}

/**
 * The URL of an HTTP breadcrumb: no user info and no fragment. The query only
 * with the option urlQuery, and with [Filtered] for the sensitive parameters.
 */
export function cleanUrl(raw: string, keepQuery?: boolean, scrub?: boolean): string {
  try {
    const url = new URL(raw, typeof location === "undefined" ? undefined : location.href);
    url.username = url.password = url.hash = "";
    if (!keepQuery) url.search = "";
    else if (scrub) {
      for (const key of new Set(url.searchParams.keys())) {
        if (isSensitiveKey(key)) url.searchParams.set(key, "[Filtered]");
      }
    }
    return url.href;
  } catch {
    return (raw.split(/[?#]/)[0] as string).replace(/\/\/[^/]*@/, "//");
  }
}

function httpLevel(status: number | undefined): Level {
  if (status === undefined || status >= 500) return "error";
  return status >= 400 ? "warning" : "info";
}

/** A short CSS selector of an element: at most 3 levels, no text. */
export function selector(element: Element | null): string {
  const parts: string[] = [];
  for (
    let node = element;
    node && parts.length < 3 && node.nodeType === 1;
    node = node.parentElement
  ) {
    let part = node.tagName.toLowerCase();
    if (node.id) part += `#${node.id}`;
    const classes = typeof node.className === "string" ? node.className.trim().split(/\s+/) : [];
    for (const name of classes.slice(0, 2)) if (name) part += `.${name}`;
    const name = node.getAttribute("name");
    if (name) part += `[name="${name}"]`;
    parts.unshift(part);
    if (node.id) break;
  }
  return parts.join(" > ");
}

export function instrument(
  add: Add,
  options: BreadcrumbOptions,
  isOwnUrl: (url: string) => boolean,
  scrub: boolean,
): () => void {
  const clean = (raw: unknown) => cleanUrl(String(raw), options.urlQuery, scrub);
  const undo: (() => void)[] = [];
  const patch = <T extends object, K extends keyof T>(
    target: T,
    name: K,
    make: (original: T[K]) => T[K],
  ) => {
    const original = target[name];
    if (typeof original !== "function") return;
    target[name] = make(original);
    undo.push(() => {
      target[name] = original;
    });
  };

  const consoleOption = options.console ?? ["warn", "error"];
  const consoleLevels: ConsoleLevel[] =
    consoleOption === true ? ["debug", "info", "log", "warn", "error"] : consoleOption || [];
  // A value or a hook of the app can log again while the SDK reads it.
  let reading = false;
  for (const method of consoleLevels) {
    patch(
      console,
      method,
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          if (!reading) {
            reading = true;
            try {
              add({
                type: "debug",
                category: "console",
                level: CONSOLE_LEVELS[method],
                message: cutString(
                  args
                    .slice(0, 20)
                    .map((arg) => text(arg, scrub))
                    .join(" "),
                ),
              });
            } catch {
              // A breadcrumb never breaks the console.
            }
            reading = false;
          }
          return (original as (...a: unknown[]) => unknown).apply(this, args);
        } as typeof original,
    );
  }

  if (options.fetch !== false && typeof fetch === "function") {
    patch(
      globalThis,
      "fetch",
      (original) =>
        function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
          const result = (original as typeof fetch).call(this, input, init);
          // A fault here never changes the result of the app.
          try {
            const request = typeof Request !== "undefined" && input instanceof Request;
            const url = clean(request ? (input as Request).url : input);
            if (isOwnUrl(url)) return result;
            const method = String(
              init?.method ?? (request ? (input as Request).method : "GET"),
            ).toUpperCase();
            const crumb = (status?: number) =>
              add({
                type: "http",
                category: "fetch",
                level: httpLevel(status),
                data: { method, url, ...(status === undefined ? {} : { status_code: status }) },
              });
            return result.then(
              (response) => {
                crumb(response?.status);
                return response;
              },
              (error: unknown) => {
                crumb();
                throw error;
              },
            );
          } catch {
            return result;
          }
        } as typeof fetch,
    );
  }

  if (options.xhr !== false && typeof XMLHttpRequest !== "undefined") {
    const info = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
    const proto = XMLHttpRequest.prototype;
    patch(
      proto,
      "open",
      (original) =>
        function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
          try {
            info.set(this, { method: String(method).toUpperCase(), url: clean(url) });
          } catch {
            // The native open reports a bad method or URL.
          }
          return (original as (...a: unknown[]) => void).call(this, method, url, ...rest);
        } as typeof original,
    );
    patch(
      proto,
      "send",
      (original) =>
        function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
          try {
            const request = info.get(this);
            if (request && !isOwnUrl(request.url)) {
              const done = () => {
                const status = this.status || undefined;
                add({
                  type: "http",
                  category: "xhr",
                  level: httpLevel(status),
                  data: { ...request, ...(status === undefined ? {} : { status_code: status }) },
                });
              };
              // The app can use the same object for many requests.
              this.addEventListener("loadend", done, { once: true });
            }
          } catch {
            // A breadcrumb never breaks the request.
          }
          return (original as (b: unknown) => void).call(this, body);
        } as typeof original,
    );
  }

  if (options.navigation !== false && typeof history !== "undefined") {
    let from = location.pathname;
    const navigate = () => {
      const to = location.pathname;
      if (to !== from) add({ type: "navigation", category: "navigation", data: { from, to } });
      from = to;
    };
    for (const method of ["pushState", "replaceState"] as const) {
      patch(
        history,
        method,
        (original) =>
          function (this: History, ...args: unknown[]) {
            const result = (original as (...a: unknown[]) => void).apply(this, args);
            navigate();
            return result;
          } as typeof original,
      );
    }
    addEventListener("popstate", navigate);
    undo.push(() => removeEventListener("popstate", navigate));
  }

  if (options.clicks !== false && typeof document !== "undefined") {
    const onClick = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target) add({ type: "user", category: "ui.click", message: selector(target) });
    };
    document.addEventListener("click", onClick, true);
    undo.push(() => document.removeEventListener("click", onClick, true));
  }

  return () => {
    for (const step of undo.reverse()) step();
  };
}
