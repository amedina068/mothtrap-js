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
import { rejectionMode } from "../src/process";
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

/** Writes a script. With the options null, it does not use the SDK. */
function script(name: string, body: string, options: string | null, first = ""): string {
  const file = join(folder, `${name}.mjs`);
  const start =
    options === null
      ? []
      : [
          `import * as Mothtrap from ${JSON.stringify(bundle)};`,
          first,
          `Mothtrap.init({ url: process.env.MOTHTRAP_TEST_URL, key: ${JSON.stringify(KEYS.server)}, shutdownTimeout: 5000, ${options} });`,
        ];
  writeFileSync(file, [...start, body].join("\n"));
  return file;
}

/** Writes the script, runs it with Node and waits for the exit. */
function run(
  name: string,
  body: string,
  options: string | null,
  flags: string[] = [],
  first = "",
): Promise<Run> {
  const file = script(name, body, options, first);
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
  test("the SDK does not report an error that the capture callback of the app gets", async () => {
    const body =
      'process.setUncaughtExceptionCaptureCallback(() => console.log("mine")); setTimeout(() => { throw new Error("x"); }, 1);';
    expect(await run("callback", body, "")).toMatchObject({ code: 0, stdout: "mine\n" });
    expect(await events()).toEqual([]);
  });

  test("a listener that the app installed before the SDK cannot make a crash a handled event", async () => {
    const listeners = ["uncaughtExceptionMonitor", "uncaughtException", "unhandledRejection"]
      .map((name) => `process.on("${name}", (error) => Mothtrap.captureException(error));`)
      .join("\n");
    const faults =
      'setTimeout(() => { throw new Error("one"); }, 1); setTimeout(() => { Promise.reject(new Error("two")); }, 50);';
    expect((await run("app-first", faults, "", [], listeners)).code).toBe(0);
    const mechanisms = (await events()).map(({ data }) => [
      data.exceptions![0]!.message,
      data.exceptions![0]!.mechanism,
    ]);
    expect(Object.fromEntries(mechanisms)).toEqual({
      one: { type: "onuncaughtexception", handled: false },
      two: { type: "onunhandledrejection", handled: false },
    });
  });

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

describe("the behavior of Node does not change", () => {
  // Each case runs with no SDK, then with the SDK. The process must end in the
  // same way: the same exit code, and the same listeners of the app.
  const LISTENERS: Record<string, string> = {
    none: "",
    exception: 'process.on("uncaughtException", () => console.log("app exception"));',
    "exception once": 'process.once("uncaughtException", () => console.log("app exception"));',
    rejection: 'process.on("unhandledRejection", () => console.log("app rejection"));',
    "rejection once": 'process.once("unhandledRejection", () => console.log("app rejection"));',
    "rejection removed":
      'const off = () => {}; process.on("unhandledRejection", off); process.off("unhandledRejection", off);',
    both: 'process.on("uncaughtException", () => console.log("app exception")); process.on("unhandledRejection", () => console.log("app rejection"));',
  };
  const FAULTS: Record<string, string> = {
    rejection: 'Promise.reject(new Error("boom"));',
    "rejection of a string": 'Promise.reject("boom");',
    exception: 'setImmediate(() => { throw new Error("boom"); });',
  };
  const MODES = ["throw", "strict", "warn", "none", "warn-with-error-code"];

  for (const mode of MODES) {
    test(`--unhandled-rejections=${mode}`, async () => {
      const cases = Object.keys(LISTENERS).flatMap((listener) =>
        Object.keys(FAULTS).map((fault) => ({ listener, fault })),
      );
      const seen = ({ code, stdout }: Run) => `${code} ${stdout.trim().split("\n").join(", ")}`;
      // The exit code tells that the process lived: 3, or 4 when Node set an
      // exit code before. While the SDK sends the last event, a timer can run.
      const alive = "setTimeout(() => { process.exitCode = process.exitCode ? 4 : 3; }, 1000);";
      const results = [];
      while (cases.length) {
        const group = cases.splice(0, 7).map(async ({ listener, fault }) => {
          const app = LISTENERS[listener]!;
          const body = `${FAULTS[fault]}\n${alive}`;
          const flags = [`--unhandled-rejections=${mode}`];
          const name = `${mode}-${listener}-${fault}`.replaceAll(" ", "-");
          const [plain, before, after] = await Promise.all([
            run(`${name}-plain`, `${app}\n${body}`, null, flags),
            run(`${name}-before`, body, "", flags, app),
            run(`${name}-after`, `${app}\n${body}`, "", flags),
          ]);
          return { name, plain: seen(plain), before: seen(before), after: seen(after) };
        });
        results.push(...(await Promise.all(group)));
      }
      for (const { name, plain, before, after } of results) {
        expect({ name, before, after }).toEqual({ name, before: plain, after: plain });
      }
      // With warn-with-error-code, a listener of the SDK removes the exit code
      // of Node. So the SDK does not see a rejection there when the app has no
      // listener: none, exception, exception once, rejection removed.
      const unseen = mode === "warn-with-error-code" ? 4 * 2 : 0;
      expect(await events()).toHaveLength(2 * (results.length - unseen));
    }, 60_000);
  }

  test("with a listener of the app, a rejection with an object keeps its detail", async () => {
    const reject = 'Promise.reject({ code: 42, password: "hunter2" });';
    const listener = 'process.on("unhandledRejection", () => {});';
    expect((await run("detail-before", reject, "", [], listener)).code).toBe(0);
    expect((await run("detail-after", `${listener}\n${reject}`, "")).code).toBe(0);
    // With no listener, only the text of Node is available.
    expect((await run("detail-none", reject, "")).code).toBe(1);
    const messages = (await events()).map(({ data }) => data.exceptions![0]!.message);
    expect(messages).toHaveLength(3);
    const detail = 'Non-Error value: {"code":42,"password":"[Filtered]"}';
    expect(messages.filter((message) => message === detail)).toHaveLength(2);
    expect(messages.filter((message) => message.includes("#<Object>"))).toHaveLength(1);
  });

  test("the SDK does not change the functions of process", async () => {
    const names = '["emit", "on", "off", "exit", "nextTick"]';
    const first = `const before = ${names}.map((name) => process[name]);`;
    const body = `console.log(${names}.every((name, n) => process[name] === before[n]));`;
    for (const mode of ["throw", "strict"]) {
      const flags = [`--unhandled-rejections=${mode}`];
      expect((await run(`same-${mode}`, body, "", flags, first)).stdout).toBe("true\n");
    }
  });

  test("with warn-with-error-code, one line tells that the SDK does not see the rejections", async () => {
    const flags = ["--unhandled-rejections=warn-with-error-code"];
    const listener = 'process.on("unhandledRejection", () => {});';
    for (const mode of ["node", "always", "never"]) {
      const none = await run(`unseen-${mode}`, "", `exitMode: "${mode}"`, flags);
      expect(none.stderr.match(/\[mothtrap\].*unhandledRejection listener/g)).toHaveLength(1);
    }
    expect((await run("seen", "", "", flags, listener)).stderr).toBe("");
    expect((await run("unseen-throw", "", "")).stderr).toBe("");
  });

  test("a flag of the command line wins over NODE_OPTIONS", () => {
    const { execArgv } = process;
    const options = process.env.NODE_OPTIONS;
    try {
      process.env.NODE_OPTIONS = "--unhandled-rejections=warn";
      process.execArgv = [];
      expect(rejectionMode()).toBe("warn");
      process.execArgv = ["--unhandled-rejections=strict"];
      expect(rejectionMode()).toBe("strict");
      process.execArgv = ["--unhandled-rejections", "none"];
      expect(rejectionMode()).toBe("none");
    } finally {
      process.execArgv = execArgv;
      if (options === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = options;
    }
  });

  test("in a worker thread, the parent gets the error", async () => {
    for (const [index, fault] of Object.values(FAULTS).entries()) {
      const worker = (name: string, options: string | null) => {
        const file = script(name, `${fault}\nsetInterval(() => {}, 1000);`, options);
        return [
          'import { Worker } from "node:worker_threads";',
          `const worker = new Worker(${JSON.stringify(file)});`,
          'worker.on("error", (error) => console.log("error", error.message.split("\\n")[0]));',
          'worker.on("exit", (code) => console.log("exit", code));',
        ].join("\n");
      };
      const plain = await run(`parent-plain-${index}`, worker(`worker-plain-${index}`, null), null);
      const sdk = await run(`parent-sdk-${index}`, worker(`worker-sdk-${index}`, ""), null);
      expect(plain.stdout).toMatch(/^error .*boom.*\nexit 1\n$/);
      expect(sdk).toEqual(plain);
    }
    expect(await events()).toHaveLength(3);
  });

  test("an error with no text gives the exit code of Node", async () => {
    const body =
      'const error = new Error("x"); Object.defineProperty(error, "message", { get() { throw Object.create(null); } }); setImmediate(() => { throw error; });';
    expect((await run("no-text", body, "")).code).toBe(1);
  });
});

// On Node 20 and 22, a native function that fails on a full stack stops the process.
test("an app that logs a stack overflow as its first line keeps its stderr", async () => {
  // The start of the SDK must not compile the code of the console.
  const app = `
    const dive = () => { try { dive(); } catch (error) { console.error("caught", error.message); } };
    dive();
    setTimeout(() => { process.stderr.write("the last line"); process.exit(0); }, 10);`;
  for (const options of [null, "globalHandlers: false"]) {
    const { code, stderr } = await run(`stderr-${options === null}`, app, options);
    expect(code).toBe(0);
    expect(stderr).toMatch(/the last line$/);
  }
});

test.each([
  ["a line", 'console.error("caught", error.message, { a: [error] });'],
  ["a request", 'http.get("http://127.0.0.1:9/").on("error", () => {});'],
  ["a fetch", 'fetch("http://127.0.0.1:9/").catch(() => {});'],
  ["a breadcrumb", 'Mothtrap.addBreadcrumb({ message: "x", data: { a: [error] } });'],
  ["a capture", 'console.warn("x"); Mothtrap.captureException(error);'],
])("an app that catches a stack overflow and then makes %s stays alive", async (name, code) => {
  const body = `
    process.stderr.write = () => true;
    let left = 300;
    const walk = () => { try { walk(); } catch (error) { if (left-- > 0) { ${code} } } };
    Mothtrap.withScope(() => {
      console.error("start");
      for (let i = 0; i < 3; i++) { left = 300; try { walk(); } catch {} }
    });
    setTimeout(() => { console.log("alive"); process.exit(0); }, 50);`;
  const result = await run(
    `deep-${name.replace(" ", "-")}`,
    body,
    "",
    [],
    'import http from "node:http";',
  );
  expect(result).toMatchObject({ code: 0, stdout: "alive\n" });
});

describe("the end of the process", () => {
  test("a second init loses no event of the first client", async () => {
    const again = `Mothtrap.init({ url: process.env.MOTHTRAP_TEST_URL, key: "${KEYS.server}" });`;
    const body = `Mothtrap.captureMessage("first client");\n${again}\nMothtrap.captureMessage("second client");`;
    expect((await run("second-init", body, "")).code).toBe(0);
    expect(await events()).toHaveLength(2);
  });

  test("a client that the app closed still sends its last events", async () => {
    const body = 'Mothtrap.captureMessage("last"); void Mothtrap.close(0);';
    expect((await run("closed", body, "")).code).toBe(0);
    expect(await events()).toHaveLength(1);
  });

  test("the queue goes out when the event loop is empty, with no flush", async () => {
    const result = await run("natural-end", 'Mothtrap.captureMessage("sent at the end");', "");
    expect(result.code).toBe(0);
    const [event] = await events();
    expect(event!.data.message?.formatted).toBe("sent at the end");
  });
});
