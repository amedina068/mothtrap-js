// These tests run a real Node process for each case: an uncaught exception
// and an unhandled rejection end the process, so they cannot run inside the
// test process. The child imports a bundle of src/ that beforeAll builds.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "tsdown";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { here, KEYS, referenceServer } from "./helpers";

const reference = referenceServer();
const folder = mkdtempSync(join(tmpdir(), "mothtrap-node-test-"));
let bundle = "";

beforeAll(async () => {
  await reference.start();
  await build({
    config: false,
    entry: { sdk: join(here, "../src/index.ts") },
    outDir: folder,
    format: ["esm"],
    platform: "node",
    dts: false,
    clean: false,
    sourcemap: false,
    fixedExtension: false,
    logLevel: "warn",
  });
  bundle = pathToFileURL(join(folder, "sdk.js")).href;
}, 60_000);

afterAll(async () => {
  await reference.stop();
  rmSync(folder, { recursive: true, force: true });
});

beforeEach(() => reference.control("reset", {}));

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Writes the script, runs it with Node and waits for the exit. */
function run(name: string, body: string, options: string, flags: string[] = []): Promise<Run> {
  const file = join(folder, `${name}.mjs`);
  writeFileSync(
    file,
    [
      `import * as Mothtrap from ${JSON.stringify(bundle)};`,
      `Mothtrap.init({ url: process.env.MOTHTRAP_TEST_URL, key: ${JSON.stringify(KEYS.server)}, shutdownTimeout: 5000, ${options} });`,
      body,
    ].join("\n"),
  );
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...flags, file], {
      env: { ...process.env, MOTHTRAP_TEST_URL: reference.url, NODE_OPTIONS: "" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

type Stored = {
  data: {
    level: string;
    message?: { formatted: string };
    exceptions?: {
      message: string;
      mechanism: { type: string; handled: boolean };
      frames: { context?: { line?: string } }[];
    }[];
  };
};

const events = async (): Promise<Stored[]> => reference.control("events");

describe("the uncaughtException handler", () => {
  test("by default it reports, prints the error and exits with code 1", async () => {
    const result = await run(
      "uncaught",
      'setTimeout(() => { throw new Error("boom uncaught"); }, 1);\nsetInterval(() => {}, 1000);',
      "",
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Error: boom uncaught");
    const [event] = await events();
    expect(event!.data.level).toBe("fatal");
    expect(event!.data.exceptions![0]).toMatchObject({
      message: "boom uncaught",
      mechanism: { type: "onuncaughtexception", handled: false },
    });
    expect(event!.data.exceptions![0]!.frames[0]!.context?.line).toContain("throw");
  });

  test("with a handler of the app, the process does not exit", async () => {
    const result = await run(
      "app-handler",
      [
        'process.on("uncaughtException", (error) => console.log("app saw", error.message));',
        'setTimeout(() => { throw new Error("handled by the app"); }, 1);',
        'setTimeout(() => console.log("still alive"), 50);',
      ].join("\n"),
      "",
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("app saw handled by the app");
    expect(result.stdout).toContain("still alive");
    expect(await events()).toHaveLength(1);
  });

  test('exitMode "always" exits also when the app has a handler', async () => {
    const result = await run(
      "always",
      [
        'process.on("uncaughtException", () => {});',
        'setTimeout(() => { throw new Error("always exit"); }, 1);',
        "setInterval(() => {}, 1000);",
      ].join("\n"),
      'exitMode: "always"',
    );
    expect(result.code).toBe(1);
    expect(await events()).toHaveLength(1);
  });

  test('exitMode "never" keeps the process alive', async () => {
    const result = await run(
      "never",
      [
        'setTimeout(() => { throw new Error("never exit"); }, 1);',
        'setTimeout(() => console.log("still alive"), 50);',
      ].join("\n"),
      'exitMode: "never"',
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("still alive");
    expect(await events()).toHaveLength(1);
  });

  test("globalHandlers: false installs no handler", async () => {
    const result = await run(
      "no-handlers",
      'setTimeout(() => { throw new Error("no handler"); }, 1);',
      "globalHandlers: false",
    );
    expect(result.code).toBe(1);
    expect(await events()).toHaveLength(0);
  });
});

describe("the unhandledRejection handler", () => {
  test("by default it reports and exits with code 1, as Node does", async () => {
    const result = await run(
      "rejection",
      'Promise.reject(new Error("boom rejected"));\nsetInterval(() => {}, 1000);',
      "",
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Error: boom rejected");
    const [event] = await events();
    expect(event!.data.level).toBe("error");
    expect(event!.data.exceptions![0]!.mechanism).toEqual({
      type: "onunhandledrejection",
      handled: false,
    });
  });

  test("with --unhandled-rejections=warn, the process does not exit", async () => {
    const result = await run(
      "rejection-warn",
      'Promise.reject(new Error("only a warning"));\nsetTimeout(() => console.log("still alive"), 50);',
      "",
      ["--unhandled-rejections=warn"],
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("still alive");
    expect(await events()).toHaveLength(1);
  });

  test("with a handler of the app, the process does not exit", async () => {
    const result = await run(
      "rejection-app",
      [
        'process.on("unhandledRejection", () => console.log("app saw it"));',
        'Promise.reject(new Error("app rejection"));',
      ].join("\n"),
      "",
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("app saw it");
    expect(await events()).toHaveLength(1);
  });
});

describe("the end of the process", () => {
  test("the queue goes out when the event loop is empty, with no flush", async () => {
    const result = await run("natural-end", 'Mothtrap.captureMessage("sent at the end");', "");
    expect(result.code).toBe(0);
    const [event] = await events();
    expect(event!.data.message?.formatted).toBe("sent at the end");
  });
});
