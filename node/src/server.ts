// The requests that the HTTP servers of the process get, with no change to a
// server, to a function of Node or to the framework of the app. Node publishes
// each request on a diagnostics channel, and then calls the app in the same
// async context.

import cluster from "node:cluster";
import { type Channel, channel } from "node:diagnostics_channel";
import type { EventEmitter } from "node:events";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import type { ServerHttp2Stream } from "node:http2";
import { Server } from "node:net";
import { UPDATE } from "./fault";
import type { RequestLike } from "./request";

type Enter = (request: RequestLike, body: EventEmitter) => void;

/** Calls enter() for each request, before the app gets it. */
export function watchRequests(enter: Enter): () => void {
  const cleanups = [
    // Each supported version of Node, for http and https.
    listen("http.server.request.start", (message) => {
      const { request } = message as { request: IncomingMessage };
      enter(request, request);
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
          get socket() {
            return stream.session?.socket;
          },
        },
        stream,
      );
    }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}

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

// The open handles. An accepted connection has the field server.
const handles = () =>
  (process as { _getActiveHandles?(): { server?: unknown }[] })._getActiveHandles?.() ?? [];

// True when the process has an accepted connection. It works with no listener on
// a channel, for the versions of Node in fault.ts.
export const hasConnection = (): boolean => handles().some((handle) => handle.server);

// True when the process listens for connections. A worker of a cluster does not
// show its server in the list. The list has no Unix socket, so the versions of
// Node in fault.ts, which do not see the requests, also read the handles.
export const isServer = (): boolean =>
  cluster.isWorker ||
  process.getActiveResourcesInfo?.().includes("TCPServerWrap") === true ||
  (UPDATE !== undefined &&
    (handles().some((handle) => handle instanceof Server) || hasConnection()));
