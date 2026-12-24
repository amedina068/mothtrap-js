import {
  type Breadcrumb,
  type CaptureContext,
  hideKey,
  type Level,
  safeText,
  type User,
} from "@mothtrap/core";
import { NodeClient, switches } from "./client";
import { captureClient, getClient, setClient, start, takeClient } from "./current";
import type { NodeOptions } from "./types";

export { parseStack } from "@mothtrap/core";
export { NodeClient } from "./client";
export { getClient } from "./current";
export { isInApp } from "./frames";
export {
  type ErrorHandlerOptions,
  errorHandler,
  requestHandler,
  wrapRequestHandler,
} from "./http";
export type { RequestLike } from "./request";
export type * from "./types";
export { SDK_VERSION } from "./version";

/**
 * Starts the SDK and installs the process handlers. With enabled: false or
 * MOTHTRAP_ENABLED=false, it does nothing and returns undefined. A second call
 * replaces the first client. If the process loads the package two times, the copy
 * with no init uses the client of the other copy.
 */
export function init(options: NodeOptions = {}): NodeClient | undefined {
  start();
  try {
    const { enabled, debug } = switches(options ?? {});
    if (enabled === false) {
      if (debug)
        console.log(
          "[mothtrap] debug: the SDK is off, so it sends nothing. The cause is the enabled option or MOTHTRAP_ENABLED.",
        );
      return undefined;
    }
    void takeClient()?.close(0);
    const client = new NodeClient(options);
    client.install();
    setClient(client);
    return client;
  } catch (error) {
    console.error(`[mothtrap] init failed: ${hideKey(safeText(error), options?.key)}`);
    takeClient();
    return undefined;
  }
}

export function captureException(error: unknown, context?: CaptureContext): string | undefined {
  return captureClient()?.captureException(error, context);
}

export function captureMessage(
  message: string,
  level?: Level,
  context?: CaptureContext,
): string | undefined {
  return captureClient()?.captureMessage(message, level, context);
}

export function addBreadcrumb(breadcrumb: Breadcrumb): void {
  getClient()?.addBreadcrumb(breadcrumb);
}

export function setUser(user: User | null): void {
  getClient()?.setUser(user);
}

export function setTag(key: string, value: string): void {
  getClient()?.setTag(key, value);
}

export function setTags(tags: Record<string, string>): void {
  getClient()?.setTags(tags);
}

export function setContext(name: string, context: Record<string, unknown> | null): void {
  getClient()?.setContext(name, context);
}

export function setExtra(key: string, value: unknown): void {
  getClient()?.setExtra(key, value);
}

export function setFingerprint(fingerprint: string[] | null): void {
  getClient()?.setFingerprint(fingerprint);
}

export function setTransaction(name: string | null): void {
  getClient()?.setTransaction(name);
}

/**
 * Runs the callback in a copy of the current scope. The breadcrumbs, the
 * user, the tags and the contexts that the callback sets stay in the copy,
 * also in its async work. Use it for a queue job or a task.
 */
export function withScope<T>(callback: () => T): T {
  const client = getClient();
  return client ? client.withScope(callback) : callback();
}

/** Sends the queue now. Resolves true when nothing waits to send. */
export function flush(timeoutMs?: number): Promise<boolean> {
  return getClient()?.flush(timeoutMs) ?? Promise.resolve(true);
}

/** Sends the queue, then removes the process handlers. */
export async function close(timeoutMs?: number): Promise<boolean> {
  const client = takeClient();
  return client ? client.close(timeoutMs) : true;
}
