import { hideKey, safeText } from "@mothtrap/core";
import { Client } from "./client";
import type { Breadcrumb, CaptureContext, Level, Options, User } from "./types";

export { parseStack } from "@mothtrap/core";
export { Client } from "./client";
export type * from "./types";
export { SDK_VERSION } from "./version";

let current: Client | undefined;

/**
 * Starts the SDK. On a server (SSR), in a worker or with enabled: false, it
 * does nothing and returns undefined. A second call replaces the first client.
 */
export function init(options: Options): Client | undefined {
  const page = typeof window !== "undefined" && typeof document !== "undefined";
  // Only a web worker and a service worker have this function. A server has no line.
  const worker = "importScripts" in globalThis;
  if (options?.enabled === false || !(page || worker)) return undefined;
  if (!page) {
    console.warn(
      "[mothtrap] The SDK does not run in a worker. It sends nothing from this worker. Send its errors to the page, and call captureException there.",
    );
    return undefined;
  }
  try {
    if (!options?.url || !options.key) {
      console.error(
        "[mothtrap] The SDK has no URL or no key. It sends nothing. Set the url and key options.",
      );
      return undefined;
    }
    if (current) void current.close(0);
    current = new Client(options);
    current.install();
    return current;
  } catch (error) {
    console.error(`[mothtrap] init failed: ${hideKey(safeText(error), options?.key)}`);
    current = undefined;
    return undefined;
  }
}

export function getClient(): Client | undefined {
  return current;
}

export function captureException(error: unknown, context?: CaptureContext): string | undefined {
  return current?.captureException(error, context);
}

export function captureMessage(
  message: string,
  level?: Level,
  context?: CaptureContext,
): string | undefined {
  return current?.captureMessage(message, level, context);
}

export function addBreadcrumb(breadcrumb: Breadcrumb): void {
  current?.addBreadcrumb(breadcrumb);
}

export function setUser(user: User | null): void {
  current?.setUser(user);
}

export function setTag(key: string, value: string): void {
  current?.setTag(key, value);
}

export function setTags(tags: Record<string, string>): void {
  current?.setTags(tags);
}

export function setContext(name: string, context: Record<string, unknown> | null): void {
  current?.setContext(name, context);
}

export function setExtra(key: string, value: unknown): void {
  current?.setExtra(key, value);
}

export function setFingerprint(fingerprint: string[] | null): void {
  current?.setFingerprint(fingerprint);
}

export function setTransaction(name: string | null): void {
  current?.setTransaction(name);
}

/** Sends the queue now. Resolves true when nothing waits to send. */
export function flush(timeoutMs?: number): Promise<boolean> {
  return current ? current.flush(timeoutMs) : Promise.resolve(true);
}

/** Sends the queue, then removes the handlers. */
export async function close(timeoutMs?: number): Promise<boolean> {
  const client = current;
  current = undefined;
  return client ? client.close(timeoutMs) : true;
}
