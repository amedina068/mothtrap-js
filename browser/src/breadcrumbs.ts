// Automatic breadcrumbs: console, fetch, XMLHttpRequest, navigation, clicks.
// Each patch keeps the function of the app and calls it.

import {
  attempt,
  bareUrl,
  consoleCrumb,
  consoleMethods,
  type Frame,
  httpCrumb,
  type KeyRule,
  scrubbed,
  sendAll,
} from "@mothtrap/core";
import type { Breadcrumb, BreadcrumbOptions } from "./types";

type Add = (breadcrumb: Breadcrumb) => void;

/**
 * The URL of an HTTP breadcrumb: no user info and no fragment. The query only
 * with the option urlQuery, and with [Filtered] for the sensitive parameters.
 */
export function cleanUrl(raw: string, keepQuery?: boolean, rule: KeyRule = sendAll): string {
  try {
    const url = new URL(raw, location.href);
    url.username = url.password = url.hash = "";
    if (!keepQuery) url.search = "";
    else {
      const params = url.searchParams;
      for (const key of new Set(params.keys())) {
        // set() removes the other values of the key, so call it only for a change.
        for (const value of params.getAll(key)) {
          const clean = scrubbed(rule, key, value, true);
          if (clean !== value) params.set(key, clean);
        }
      }
    }
    return url.href;
  } catch {
    return bareUrl(raw);
  }
}

/** A short CSS selector of an element: at most 3 levels, no text. */
export function selector(element: Element | null): string {
  const parts: string[] = [];
  for (
    let node = element;
    node && parts.length < 3 && node.nodeType === 1;
    node = node.parentElement
  ) {
    // In a form, a field with the name "tagName" or "id" is in the place of the property.
    let part = typeof node.tagName === "string" ? node.tagName.toLowerCase() : "form";
    const id = node.getAttribute("id");
    if (id) part += `#${id}`;
    const classes = typeof node.className === "string" ? node.className.trim().split(/\s+/) : [];
    for (const name of classes.slice(0, 2)) if (name) part += `.${name}`;
    const name = node.getAttribute("name");
    if (name) part += `[name="${name}"]`;
    parts.unshift(part);
    if (id) break;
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
  rule: KeyRule,
): () => void {
  const clean = (raw: unknown) => cleanUrl(String(raw), options.urlQuery, rule);
  const http = (category: string, request: { method: string; url: string }, status?: number) =>
    add(httpCrumb(category, request, status));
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
    // Other code can have its own wrapper on top. Then this wrapper stays. The page can
    // also have a read-only object, and then the SDK has no breadcrumb of it.
    const swap = (from: T[K], to: T[K]) =>
      attempt(() => {
        if (target[name] === from) target[name] = to;
      });
    swap(original, wrapper);
    undo.push(() => swap(wrapper, original));
  };

  // A value or a hook of the app can log again while the SDK reads it.
  let reading = false;
  for (const method of consoleMethods(options.console)) {
    patch(console, method, (original) => ({
      mothtrapWrapper(this: unknown, ...args: unknown[]) {
        if (active && !reading) {
          reading = true;
          try {
            add(consoleCrumb(method, args, rule));
          } catch {
            // A breadcrumb never breaks the console.
          }
          reading = false;
        }
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      },
    }));
  }

  if (options.fetch !== false) {
    patch(globalThis, "fetch", (original) => ({
      mothtrapWrapper(this: unknown, input: RequestInfo | URL, init?: RequestInit) {
        const result = (original as typeof fetch).call(this, input, init);
        if (!active) return result;
        // A fault here never changes the result of the app.
        try {
          const request = input instanceof Request;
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

  if (options.navigation !== false) {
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

  if (options.clicks !== false) {
    const onClick = ({ target }: Event) =>
      void attempt(() => {
        if (target instanceof Element)
          add({ type: "user", category: "ui.click", message: selector(target) });
      });
    document.addEventListener("click", onClick, true);
    undo.push(() => document.removeEventListener("click", onClick, true));
  }

  active = true;
  return () => {
    active = false;
    for (const step of undo.reverse()) step();
  };
}
