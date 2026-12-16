// Starts the reference ingest server of contract/server for the suite.
import type { TestProject } from "vitest/node";
import { createReferenceServer } from "../../../contract/server/server.mjs";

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
