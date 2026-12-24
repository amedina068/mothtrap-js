// The client of init().
//
// A process can load this package two times: ESM and CommonJS, or two bundles of
// one app, as Next.js makes them. A copy where the app did not call init() uses
// the client that the last init() of the process made. A copy with its own init()
// uses only its own client, so two apps in one process stay apart.

import { needStack } from "@mothtrap/core";
import { type NodeClient, switches } from "./client";

interface Shared {
  client?: NodeClient | undefined;
  /** True after an init(), or after the line about no init(). */
  known?: boolean;
}

// Change the number when a method of the client changes. Then the copies of two
// versions do not share a client.
const KEY = Symbol.for("mothtrap.node.v1");

let shared: Shared = {};
try {
  const all = globalThis as { [KEY]?: Shared };
  all[KEY] ??= shared;
  if (Object.isExtensible(all[KEY])) shared = all[KEY];
} catch {
  // The app froze the global object.
}

let own: NodeClient | undefined;
let started = false;

/** The client of init(), or undefined before init() and after close(). */
export function getClient(): NodeClient | undefined {
  if (started) return own;
  return typeof shared.client?.captureException === "function" ? shared.client : undefined;
}

// The client for a capture. With no init() in the process, it writes one line.
export function captureClient(): NodeClient | undefined {
  const client = getClient();
  if (!client && !shared.known) {
    try {
      // The console on a full stack can stop the process.
      needStack(500);
      shared.known = true;
      if (switches({}).enabled)
        console.warn(
          "[mothtrap] The SDK sends nothing, because the app did not call init() first.",
        );
    } catch {
      // The stack is full, or the console is not available.
    }
  }
  return client;
}

// This copy of the package has its own init().
export function start(): void {
  started = shared.known = true;
}

// Sets the client of this copy.
export function setClient(client: NodeClient): void {
  own = shared.client = client;
}

// Forgets the client of this copy, and returns it. A copy with no init() cannot
// stop the client of the app.
export function takeClient(): NodeClient | undefined {
  const client = own;
  if (client && shared.client === client) shared.client = undefined;
  own = undefined;
  return client;
}
