// The request data of an event (PROTOCOL.md, section 10, "request"), from a
// Node http.IncomingMessage or an Express request. The rules are the rules of
// the PHP SDK: an allow list of headers, no cookies, no body by default.

import type { IncomingHttpHeaders } from "node:http";
import { isIP } from "node:net";
import {
  attempt,
  bareUrl,
  cutString,
  hasProxy,
  hideSecrets,
  isJsonBody,
  isUrl,
  type KeyRule,
  normalize,
  normalizeMap,
  property,
  type RequestData,
  type Rules,
  safely,
  sendAll,
  type Trace,
  type User,
  withOwnBudget,
} from "@mothtrap/core";
import type { RequestBodyPolicy } from "./types";

/** The characters of a body that the scrub rules read. The URL and the headers cannot use them. */
const BODY_CHARS = 64 * 1024;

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
  /** Express: the app that serves the request. */
  app?: any;
  /** Express: the path of the router that serves the request. */
  baseUrl?: string | undefined;
  /** Express and Passport: the user of the request. */
  user?: any;
}

type UserOptions = {
  [K in "sendUserEmail" | "sendUserName"]?: boolean | undefined;
};

export interface RequestOptions extends UserOptions {
  requestBody: RequestBodyPolicy;
  requestHeaders: string[];
  rule: KeyRule;
}

export interface CollectedRequest {
  request: RequestData;
  ip?: string;
  trace?: Trace;
}

// The headers that hold a URL or a path.
const URL_HEADERS = /^(referer|origin|(content-)?location|destination|x-([\w-]+-)?ur[il])$/;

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
export function filterHeaders(
  headers: IncomingHttpHeaders,
  options: RequestOptions,
): Record<string, string> {
  const extra = options.requestHeaders.map((name) => name.toLowerCase());
  const allowed = new Set([...DEFAULT_HEADERS, ...extra]);
  const { rules } = options.rule;
  const out: Record<string, string> = {};
  for (const [name, raw] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (!allowed.has(lower)) continue;
    const value = headerValue(raw);
    if (value === undefined) continue;
    const url = URL_HEADERS.test(lower) || isUrl(value);
    const text = url ? bareUrl(value) : value;
    const clean = rules ? safely(() => rules.header(lower, text, url)) : text;
    out[headerCase(lower)] = cutString(clean, 1024);
  }
  return out;
}

// The query or the form as an object. A repeated key gives a list.
function pairs(text: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  let count = 0;
  for (const [key, value] of new URLSearchParams(text)) {
    const part = cutString(value, 1024);
    const before = out[key];
    if (before === undefined) {
      if (count++ >= MAX_QUERY_KEYS) break;
      out[key] = part;
    } else if (Array.isArray(before)) {
      if (before.length < MAX_QUERY_KEYS) before.push(part);
    } else {
      out[key] = [before, part];
    }
  }
  return (normalizeMap(out, sendAll) as Record<string, string | string[]> | undefined) ?? {};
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
  // Another value, for example true, is not a policy. It sends no body.
  if (policy !== "small" && policy !== "always") return { body_omitted: "policy" };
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
  const { rules } = options.rule;
  if (typeof body === "string" && form) {
    // The rules read the text, because a password with "&" is more than one value.
    const text = rules ? safely(() => rules.body(body as string, true)) : body;
    // The type can be incorrect, for example with JSON in curl -d.
    if (text.includes("=") && !isJsonBody(body)) return { body: pairs(text) };
    return { body: cutString(text) };
  }
  const clean = (rules: Rules, copy: unknown) =>
    typeof copy === "string"
      ? rules.body(copy, false, typeof body === "string" ? body : undefined)
      : rules.bodyValue(copy);
  return { body: normalize(body, options.rule, false, undefined, undefined, clean) };
}

// Reads the W3C traceparent header into the trace object of the event.
export function traceData(header: string | undefined): Trace | undefined {
  const match = /^[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(
    header?.trim().toLowerCase() ?? "",
  );
  return match ? { trace_id: match[1]!, parent_span_id: match[2]! } : undefined;
}

// The user that the app put on the request, for example with Passport. The app did not
// give it to the SDK, so only the id goes out, and the other fields need their options.
// No getter and no Proxy of the app runs. An id that is an email address or a secret does
// not go out. The result has no id when the SDK found a user with no id that it can send.
export function requestUser(req: RequestLike, options: UserOptions): User | undefined {
  return attempt(() => {
    const read = (object: unknown, key: string): unknown =>
      object && !hasProxy(object) ? property(object, key)?.value : undefined;
    const user = read(req, "user");
    if (!user || typeof user !== "object") return undefined;
    const names = ["id"];
    if (options.sendUserEmail) names.push("email");
    if (options.sendUserName) names.push("username", "name");
    const out: User = {};
    for (const name of names) {
      const value = read(user, name);
      if (/^(string|number|bigint)$/.test(typeof value)) out[name] = value;
    }
    const id = String(out.id);
    if ((/@|%40/.test(id) && !options.sendUserEmail) || hideSecrets(id, undefined, true) !== id)
      delete out.id;
    return out;
  });
}

// The address that Express trusts, else the address of the connection. Any client can write
// X-Forwarded-For, so the SDK does not read it. The function "trust proxy" of the app can throw.
const clientIp = (req: RequestLike): string | undefined =>
  attempt(() => {
    const ip = req.ip ?? req.socket?.remoteAddress;
    // With "trust proxy", Express can give a text that is not an address.
    return isIP(ip ?? "") ? ip : undefined;
  });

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
    app: req.app,
    baseUrl: req.baseUrl,
    user: requestUser(req, options),
    headers,
    protocol: req.protocol ?? (req.socket?.encrypted ? "https" : "http"),
    ip: clientIp(req),
  };
}

// The request data of an event, the client address and the trace ids.
// `transaction` can be the template of the route. It tells which part of the path is a secret.
export function collectRequest(
  req: RequestLike,
  options: RequestOptions,
  transaction?: string,
): CollectedRequest {
  const raw = req.originalUrl ?? req.url ?? "/";
  const host = headerValue(req.headers.host ?? req.headers[":authority"]) ?? "localhost";
  const scheme = req.protocol ?? (req.socket?.encrypted ? "https" : "http");
  const full = `${scheme}://${host}${/^[?#]|^$/.test(raw) ? "/" : ""}${raw}`;
  const { rules } = options.rule;
  const [clean = ""] = (rules ? safely(() => rules.url(full, transaction)) : full).split("#");
  const mark = clean.indexOf("?");
  const request: RequestData = {
    method: (req.method ?? "GET").toUpperCase(),
    // No query string and no fragment: they can hold tokens.
    url: cutString(mark < 0 ? clean : clean.slice(0, mark), 2048),
  };
  const query = pairs(mark < 0 ? "" : clean.slice(mark + 1));
  if (Object.keys(query).length > 0) request.query = query;
  const headers = filterHeaders(req.headers, options);
  if (Object.keys(headers).length > 0) request.headers = headers;
  Object.assign(
    request,
    withOwnBudget(BODY_CHARS, () => bodyData(req, options)),
  );
  const out: CollectedRequest = { request };
  const ip = clientIp(req);
  if (ip) out.ip = ip;
  const trace = traceData(headerValue(req.headers.traceparent));
  if (trace) out.trace = trace;
  return out;
}
