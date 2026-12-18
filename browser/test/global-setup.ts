// Starts the reference ingest server of the pinned mothtrap-protocol tag for
// the suite. scripts/fetch-protocol.sh gets that tag.
import type { TestProject } from "vitest/node";
import { createReferenceServer } from "../../.mothtrap-protocol/contract/server/server.mjs";

declare module "vitest" {
  export interface ProvidedContext {
    serverUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const reference = createReferenceServer();
  const url: string = await reference.listen();
  project.provide("serverUrl", url);
  return () => reference.close();
}
