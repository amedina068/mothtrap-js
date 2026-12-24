// Automatic breadcrumbs: the console and the outgoing HTTP requests. Node
// publishes both on diagnostics channels, so the SDK changes no function of the
// app. Only Node before 24 has no channel for the console.

import { Console } from "node:console";
import type { ClientRequest, IncomingMessage } from "node:http";
import { Writable } from "node:stream";
import {
  type Breadcrumb,
  bareUrl,
  type ConsoleLevel,
  hideSecrets,
  httpCrumb,
} from "@mothtrap/core";
import { all, listen } from "./server";

let channels: boolean | undefined;

// True when Node publishes the console calls. The version of Node does not tell it.
function hasConsoleChannels(): boolean {
  if (channels === undefined) {
    channels = false;
    const stop = listen("console.debug", () => {
      channels = true;
    });
    new Console(new Writable({ write: (_chunk, _encoding, done) => done() })).debug();
    stop();
  }
  return channels;
}

// Calls add() before each of these console methods writes its line.
export function watchConsole(
  methods: ConsoleLevel[],
  add: (method: ConsoleLevel, args: unknown[]) => void,
): () => void {
  // A value of the app can log again while the SDK reads it.
  let reading = false;
  const read = (method: ConsoleLevel, args: unknown[]) => {
    if (reading) return;
    reading = true;
    try {
      add(method, args);
    } catch {
      // A breadcrumb never breaks the console.
    }
    reading = false;
  };
  return all(
    methods.map((method) => {
      if (hasConsoleChannels())
        return listen(`console.${method}`, (args) => read(method, args as unknown[]));
      const original = console[method];
      const wrapper = (...args: unknown[]) => {
        read(method, args);
        original.apply(console, args);
      };
      console[method] = wrapper;
      return () => {
        // Other code can have its own wrapper on top. Then this wrapper stays.
        if (console[method] === wrapper) console[method] = original;
        reading = true;
      };
    }),
  );
}

const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
// A long part with digits, and with letters of the two cases, or with no hyphen.
const TOKEN = /^(?=.*\d)((?=.*[a-z])(?=.*[A-Z])[\w:.~-]{20,}|\w{32,})$/;

// The URL with no user, no query string and no part that looks like a secret.
// The path of a webhook or of a bot can have its key.
export function safeUrl(url: string): string {
  const parts = hideSecrets(bareUrl(url.slice(0, 2048))).split("/");
  return parts
    .map((part, at) => (at > 2 && TOKEN.test(part) && !UUID.test(part) ? "[Filtered]" : part))
    .join("/");
}

interface Call<S> {
  scope: S;
  started: number;
  category: string;
  method: string;
  url: string;
}

// The fields of a request of undici that the SDK reads. The global fetch uses undici.
interface UndiciRequest {
  origin?: unknown;
  path?: string;
  method?: string;
}

// Calls add() after each outgoing request, with the scope that the code had at
// its start. The end of a request can run in the scope of another one.
export function watchHttp<S extends object>(
  ownUrl: string,
  scopeNow: () => S | undefined,
  add: (breadcrumb: Breadcrumb, scope: S) => void,
): () => void {
  const calls = new WeakMap<object, Call<S>>();
  const start = (category: string, request: object, method = "GET", url: string) => {
    if (calls.has(request) || method === "CONNECT" || url === ownUrl) return;
    const scope = scopeNow();
    if (scope) calls.set(request, { scope, started: performance.now(), category, method, url });
  };
  const end = (request: object, status?: number) => {
    const call = calls.get(request);
    if (!call) return;
    calls.delete(request);
    const { scope, started, category, method, url } = call;
    const duration_ms = Math.round(performance.now() - started);
    add(httpCrumb(category, { method, url: safeUrl(url), duration_ms }, status), scope);
  };
  const startNode = (message: unknown) => {
    const { request } = message as { request: ClientRequest };
    const { method, path, protocol, host } = request;
    // A request to a proxy has the full URL as its path.
    const base = path.startsWith("/") ? `${protocol}//${request.getHeader("host") ?? host}` : "";
    start("http", request, method, base + path);
  };
  return all([
    listen("http.client.request.created", startNode),
    // Node 20 has only this one. It comes after the first one.
    listen("http.client.request.start", startNode),
    listen("http.client.response.finish", (message) => {
      const { request, response } = message as {
        request: ClientRequest;
        response: IncomingMessage;
      };
      end(request, response.statusCode);
    }),
    listen("http.client.request.error", (message) => end((message as { request: object }).request)),
    listen("undici:request:create", (message) => {
      const { request } = message as { request: UndiciRequest };
      start("fetch", request, request.method, `${request.origin}${request.path}`);
    }),
    listen("undici:request:headers", (message) => {
      const { request, response } = message as {
        request: object;
        response: { statusCode: number };
      };
      end(request, response.statusCode);
    }),
    listen("undici:request:error", (message) => end((message as { request: object }).request)),
  ]);
}
