// The request data of an event (PROTOCOL.md, section 10, "request"), from a
// Node http.IncomingMessage or an Express request. The rules are the rules of
// the PHP SDK: an allow list of headers, no cookies, no body by default.

import type { IncomingHttpHeaders } from "node:http";
import {
  cutString,
  isSensitiveKey,
  normalize,
  normalizeMap,
  type RequestData,
  type Trace,
} from "@mothtrap/core";
import type { RequestBodyPolicy } from "./types";

// The headers that the SDK sends by default.
export const DEFAULT_HEADERS: string[] = [
  "accept",
  "accept-language",
  "content-type",
  "content-length",
  "host",
  "origin",
  "referer",
  "user-agent",
  "x-request-id",
  "x-forwarded-for",
];

export const SMALL_BODY_BYTES: number = 10 * 1024;
export const LARGE_BODY_BYTES: number = 64 * 1024;
const MAX_QUERY_KEYS = 100;

/** The fields of http.IncomingMessage and of an Express request that the SDK reads. */
export interface RequestLike {
  method?: string | undefined;
  url?: string | undefined;
  /** Express: the URL before the routers changed req.url. */
  originalUrl?: string | undefined;
  headers: IncomingHttpHeaders;
  socket?: { remoteAddress?: string | undefined; encrypted?: boolean } | null | undefined;
  /** Express: "http" or "https", with the trust proxy setting of the app. */
  protocol?: string | undefined;
  /** Express: the client address, with the trust proxy setting of the app. */
  ip?: string | undefined;
  /** The parsed body, for example from express.json(). */
  body?: unknown;
  /** HTTP/2: the stream of the request. */
  stream?: object | undefined;
  /** Express: the route that serves the request. */
  route?: { path?: unknown } | undefined;
  /** Express: the path of the router that serves the request. */
  baseUrl?: string | undefined;
}

export interface RequestOptions {
  requestBody: RequestBodyPolicy;
  requestHeaders: string[];
  sendUserIp: boolean;
  scrub: boolean;
}

export interface CollectedRequest {
  request: RequestData;
  ip?: string;
  trace?: Trace;
}

// The headers that hold a URL or a path.
const URL_HEADERS = /^(referer|origin|(content-)?location|destination|x-([\w-]+-)?ur[il])$/;
// A value that starts as a URL or as a path.
const URL_VALUE = /^([a-z][\w+.-]*:\/)?\//i;

// The URL rule of the event: no user info, no query string and no fragment.
function cleanUrl(url: string): string {
  return url.split(/[?#]/)[0]!.replace(/^([a-z][\w+.-]*:)?\/\/[^/\\]*@/i, "$1//");
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value.join(", ") : value;
}

// user-agent becomes User-Agent.
function headerCase(name: string): string {
  return name.replace(
    /(^|-)([a-z])/g,
    (_, dash: string, letter: string) => dash + letter.toUpperCase(),
  );
}

// Keeps the headers of the allow list. Authorization, Cookie, Set-Cookie and
// Proxy-Authorization go only when the app adds them by name.
// X-Forwarded-For has the client address, so it needs sendUserIp or its name
// in requestHeaders.
export function filterHeaders(
  headers: IncomingHttpHeaders,
  options: RequestOptions,
): Record<string, string> {
  const extra = options.requestHeaders.map((name) => name.toLowerCase());
  const allowed = new Set([...DEFAULT_HEADERS, ...extra]);
  const forwarded = options.sendUserIp || extra.includes("x-forwarded-for");
  const out: Record<string, string> = {};
  for (const [name, raw] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (!allowed.has(lower) || (lower === "x-forwarded-for" && !forwarded)) continue;
    const value = headerValue(raw);
    if (value === undefined) continue;
    const url = URL_HEADERS.test(lower) || URL_VALUE.test(value);
    out[headerCase(lower)] = cutString(url ? cleanUrl(value) : value, 1024);
  }
  // The key rule comes last, so it wins.
  return (normalizeMap(out, options.scrub) as Record<string, string> | undefined) ?? {};
}

// The query as an object. A repeated key gives a list.
export function queryData(search: string, scrub: boolean): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  let count = 0;
  for (const [key, value] of new URLSearchParams(search)) {
    const text = cutString(value, 1024);
    const before = out[key];
    if (before === undefined) {
      if (count++ >= MAX_QUERY_KEYS) break;
      out[key] = text;
    } else if (Array.isArray(before)) {
      if (before.length < MAX_QUERY_KEYS) before.push(text);
    } else {
      out[key] = [before, text];
    }
  }
  return (normalizeMap(out, scrub) as Record<string, string | string[]> | undefined) ?? {};
}

function byteSize(value: unknown): number {
  if (typeof value === "string") return Buffer.byteLength(value);
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

// The body by the body policy, or the reason why the event has no body.
export function bodyData(
  req: RequestLike,
  options: RequestOptions,
): Pick<RequestData, "body" | "body_omitted"> {
  const policy = options.requestBody;
  if (policy === "never") return { body_omitted: "policy" };
  const limit = policy === "small" ? SMALL_BODY_BYTES : LARGE_BODY_BYTES;
  const type = headerValue(req.headers["content-type"])?.toLowerCase() ?? "";
  const length = Number(headerValue(req.headers["content-length"]) ?? 0);
  const json = type.includes("json");
  const form = type.includes("application/x-www-form-urlencoded");
  if (type.includes("multipart/form-data")) return { body_omitted: "binary" };
  if (length > limit) return { body_omitted: "too_large" };
  let body = req.body;
  if (body === undefined || body === null) return { body_omitted: "not_read" };
  if (body instanceof Uint8Array) {
    if (!json && !form) return { body_omitted: "binary" };
    body = Buffer.from(body).toString("utf8");
  }
  if (typeof body === "string" && !json && !form && !type.startsWith("text/")) {
    return { body_omitted: "binary" };
  }
  if (byteSize(body) > limit) return { body_omitted: "too_large" };
  if (typeof body === "string" && json) {
    try {
      body = JSON.parse(body);
    } catch {
      // The text goes out as it is.
    }
  }
  if (typeof body === "string" && form) body = Object.fromEntries(new URLSearchParams(body));
  // A text has no keys to filter, so one sensitive word hides all of it.
  if (typeof body === "string" && options.scrub && isSensitiveKey(body)) {
    return { body: "[Filtered]" };
  }
  return { body: normalize(body, options.scrub) };
}

// Reads the W3C traceparent header into the trace object of the event.
export function traceData(header: string | undefined): Trace | undefined {
  const match = /^[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(
    header?.trim().toLowerCase() ?? "",
  );
  return match ? { trace_id: match[1]!, parent_span_id: match[2]! } : undefined;
}

const parts = (path: string): string[] => path.split("/").filter(Boolean);

// The method and the route template of an Express request, for example
// "GET /orders/:id". A route with a pattern or a list of paths has no template.
export function routeName(req: RequestLike): string | undefined {
  const route = req.route?.path;
  if (typeof route !== "string") return undefined;
  let base = req.baseUrl ?? "";
  // After the router ends, for example in the error middleware, Express clears
  // baseUrl. The start of the URL is then the path of the router.
  if (!base && !/[*?+(){}]/.test(route)) {
    const path = parts((req.originalUrl ?? "").split(/[?#]/)[0]!);
    const count = path.length - parts(route).length;
    if (count > 0) base = `/${path.slice(0, count).join("/")}`;
  }
  return `${(req.method ?? "GET").toUpperCase()} ${base + (base && route === "/" ? "" : route)}`;
}

// The fields that an event after the response needs, with no body. The scope
// keeps this copy, because the request itself can use much memory.
export function slimRequest(req: RequestLike, options: RequestOptions): RequestLike {
  const headers: IncomingHttpHeaders = {};
  const names = [...DEFAULT_HEADERS, "traceparent", ":authority", ...options.requestHeaders];
  for (const name of names) {
    const value = req.headers[name.toLowerCase()];
    if (value !== undefined) headers[name.toLowerCase()] = value;
  }
  return {
    method: req.method,
    url: req.url,
    originalUrl: req.originalUrl,
    route: req.route,
    baseUrl: req.baseUrl,
    headers,
    protocol: req.protocol ?? (req.socket?.encrypted ? "https" : "http"),
    ip: options.sendUserIp ? (req.ip ?? req.socket?.remoteAddress) : undefined,
  };
}

// The request data of an event, the client address and the trace ids.
export function collectRequest(req: RequestLike, options: RequestOptions): CollectedRequest {
  const raw = (req.originalUrl ?? req.url ?? "/").split("#")[0]!;
  const mark = raw.indexOf("?");
  const path = mark < 0 ? raw : raw.slice(0, mark);
  const search = mark < 0 ? "" : raw.slice(mark + 1);
  const host = headerValue(req.headers.host ?? req.headers[":authority"]) ?? "localhost";
  const scheme = req.protocol ?? (req.socket?.encrypted ? "https" : "http");
  const request: RequestData = {
    method: (req.method ?? "GET").toUpperCase(),
    // No query string and no fragment: they can hold tokens.
    url: cutString(`${scheme}://${host}${path || "/"}`, 2048),
  };
  const query = queryData(search, options.scrub);
  if (Object.keys(query).length > 0) request.query = query;
  const headers = filterHeaders(req.headers, options);
  if (Object.keys(headers).length > 0) request.headers = headers;
  Object.assign(request, bodyData(req, options));
  const out: CollectedRequest = { request };
  const ip = req.ip ?? req.socket?.remoteAddress;
  if (ip) out.ip = ip;
  const trace = traceData(headerValue(req.headers.traceparent));
  if (trace) out.trace = trace;
  return out;
}
