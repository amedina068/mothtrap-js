import type { NodeClient } from "./client";

let current: NodeClient | undefined;

/** The client of init(), or undefined before init() and after close(). */
export function getClient(): NodeClient | undefined {
  return current;
}

export function setClient(client: NodeClient | undefined): void {
  current = client;
}
