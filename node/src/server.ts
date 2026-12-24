// The requests that the HTTP servers of the process get, with no change to a
// server, to a function of Node or to the framework of the app. Node publishes
// each request on a diagnostics channel, and then calls the app in the same
// async context.

import cluster from "node:cluster";
import { type Channel, channel } from "node:diagnostics_channel";
import type { EventEmitter } from "node:events";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { ServerHttp2Stream } from "node:http2";
import { Server } from "node:net";
import { BLIND } from "./fault";
import type { RequestLike } from "./request";

/** The part of a request, a response or a stream that gives the events. */
export type Events = Partial<
  Pick<EventEmitter, "prependListener" | "getMaxListeners" | "setMaxListeners">
>;

// Makes room for one more listener for each event. Without it, the listeners of
// the SDK can cause the MaxListenersExceededWarning of Node. 0 is no limit.
export function makeRoom(target: Events | undefined): void {
  const max = target?.getMaxListeners?.();
  if (max) target?.setMaxListeners?.(max + 1);
}

type Enter = (request: RequestLike, body: Events, response: Events) => void;

// Calls enter() for each request, before the app gets it.
export function watchRequests(enter: Enter): () => void {
  return all([
    // Each supported version of Node, for http and https.
    listen("http.server.request.start", (message) => {
      const { request, response } = message as {
        request: IncomingMessage;
        response: ServerResponse;
      };
      enter(request, request, response);
    }),
    // Node 22.17, 24.2 and later.
    listen("http2.server.stream.start", (message) => {
      const { stream, headers } = message as {
        stream: ServerHttp2Stream;
        headers: IncomingHttpHeaders;
      };
      enter(
        {
          method: headers[":method"] as string | undefined,
          url: headers[":path"] as string | undefined,
          headers,
          stream,
          protocol: stream.session?.encrypted ? "https" : "http",
          get socket() {
            return stream.session?.socket;
          },
        },
        stream,
        stream,
      );
    }),
  ]);
}

// Calls found() with the method and the route template of each request that
// Fastify 5 gives to a handler. Fastify 4 has no such channel.
export function watchRoutes(found: (request: RequestLike, route: string) => void): () => void {
  return listen("tracing:fastify.request.handler:start", (message) => {
    const { request, route } = message as {
      request: { method: string; raw: RequestLike };
      route: { url: string };
    };
    found(request.raw, `${request.method} ${route.url}`);
  });
}

// Calls mark(false) when the process listens for connections, and mark(true) when it
// gets one. It uses no AsyncLocalStorage, so it is safe on each version of Node.
export function watchServers(mark: (connected: boolean) => void): () => void {
  return all([
    // Node 20.19, 22.12 and later.
    listen("tracing:net.server.listen:asyncStart", () => mark(false)),
    listen("net.server.socket", () => mark(true)),
    // The first versions of Node 18 have only this one.
    listen("http.server.request.start", () => mark(true)),
  ]);
}

const all = (cleanups: (() => void)[]) => () => {
  for (const cleanup of cleanups) cleanup();
};

function listen(name: string, run: (message: unknown) => void): () => void {
  // An error in a listener of a channel stops the process.
  const listener = (message: unknown) => {
    try {
      run(message);
    } catch {
      // The request has no scope of its own.
    }
  };
  // The channel has no strong reference in some versions of Node.
  const source: Channel = channel(name);
  source.subscribe(listener);
  return () => void source.unsubscribe(listener);
}

// Looks for a server that started before the SDK, or that no channel shows. It
// reads all the open handles, so do not call it for each breadcrumb.
export function findServer(): { serves: boolean; connected: boolean } {
  const handles =
    (process as { _getActiveHandles?(): { server?: unknown }[] })._getActiveHandles?.() ?? [];
  // An accepted connection has the field server.
  const connected = handles.some((handle) => handle.server);
  return {
    connected,
    // A worker of a cluster does not show its server.
    serves:
      BLIND || cluster.isWorker || connected || handles.some((handle) => handle instanceof Server),
  };
}
