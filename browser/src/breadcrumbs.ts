// Automatic breadcrumbs: console, fetch, XMLHttpRequest, navigation, clicks.
// Each patch keeps the function of the app and calls it.

import {
  bareUrl,
  compact,
  cutString,
  type Frame,
  isSensitiveParam,
  normalize,
} from "@mothtrap/core";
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
        if (isSensitiveParam(key)) url.searchParams.set(key, "[Filtered]");
      }
    }
    return url.href;
  } catch {
    return bareUrl(raw);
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

/**
 * True for the frame of a wrapper. Each wrapper is a method with the name
 * mothtrapWrapper, because a minifier keeps the name of a method.
 */
export const isWrapper = (frame: Frame): boolean =>
  /\bmothtrapWrapper\b/.test(frame.function ?? "");

export function instrument(
  add: Add,
  options: BreadcrumbOptions,
  isOwnUrl: (url: string) => boolean,
  scrub: boolean,
): () => void {
  const clean = (raw: unknown) => cleanUrl(String(raw), options.urlQuery, scrub);
  const http = (category: string, request: { method: string; url: string }, status?: number) =>
    add({
      type: "http",
      category,
      level: httpLevel(status),
      data: compact({ ...request, status_code: status }),
    });
  const undo: (() => void)[] = [];
  // When it is false, a wrapper only calls the original function.
  let active = false;
  const patch = <T extends object, K extends keyof T>(
    target: T,
    name: K,
    make: (original: T[K]) => { mothtrapWrapper: unknown },
  ) => {
    const original = target[name];
    if (typeof original !== "function") return;
    const wrapper = make(original).mothtrapWrapper as T[K];
    target[name] = wrapper;
    undo.push(() => {
      // Other code can have its own wrapper on top. Then this wrapper stays.
      if (target[name] === wrapper) target[name] = original;
    });
  };

  const consoleOption = options.console ?? ["warn", "error"];
  const consoleLevels: ConsoleLevel[] =
    consoleOption === true ? (Object.keys(CONSOLE_LEVELS) as ConsoleLevel[]) : consoleOption || [];
  // A value or a hook of the app can log again while the SDK reads it.
  let reading = false;
  for (const method of consoleLevels) {
    patch(console, method, (original) => ({
      mothtrapWrapper(this: unknown, ...args: unknown[]) {
        if (active && !reading) {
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
      },
    }));
  }

  if (options.fetch !== false && typeof fetch === "function") {
    patch(globalThis, "fetch", (original) => ({
      mothtrapWrapper(this: unknown, input: RequestInfo | URL, init?: RequestInit) {
        const result = (original as typeof fetch).call(this, input, init);
        if (!active) return result;
        // A fault here never changes the result of the app.
        try {
          const request = typeof Request !== "undefined" && input instanceof Request;
          const url = clean(request ? (input as Request).url : input);
          if (isOwnUrl(url)) return result;
          const method = String(
            init?.method ?? (request ? (input as Request).method : "GET"),
          ).toUpperCase();
          const crumb = (status?: number) => http("fetch", { method, url }, status);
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
      },
    }));
  }

  if (options.xhr !== false && typeof XMLHttpRequest !== "undefined") {
    const info = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
    const done = (event: Event) => {
      const xhr = event.target as XMLHttpRequest;
      const request = info.get(xhr);
      // State 2 has the status, and it comes before each listener of the app for
      // the end of the request. A request with no answer goes to state 4.
      if (!active || xhr.readyState < 2 || !request || isOwnUrl(request.url)) return;
      info.delete(xhr);
      http("xhr", request, xhr.status || undefined);
    };
    patch(XMLHttpRequest.prototype, "open", (original) => ({
      mothtrapWrapper(this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
        const result = (original as (...a: unknown[]) => void).call(this, method, url, ...rest);
        try {
          if (active) {
            info.set(this, { method: String(method).toUpperCase(), url: clean(url) });
            // A second open() adds the same function, so it has no effect.
            this.addEventListener("readystatechange", done);
          }
        } catch {
          // A breadcrumb never breaks the request.
        }
        return result;
      },
    }));
  }

  if (options.navigation !== false && typeof history !== "undefined") {
    let from = location.pathname;
    const navigate = () => {
      const to = location.pathname;
      if (to !== from) add({ type: "navigation", category: "navigation", data: { from, to } });
      from = to;
    };
    for (const method of ["pushState", "replaceState"] as const) {
      patch(history, method, (original) => ({
        mothtrapWrapper(this: History, ...args: unknown[]) {
          const result = (original as (...a: unknown[]) => void).apply(this, args);
          if (active) navigate();
          return result;
        },
      }));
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

  active = true;
  return () => {
    active = false;
    for (const step of undo.reverse()) step();
  };
}
