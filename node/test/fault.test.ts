// CVE-2025-59466 of Node: an active AsyncLocalStorage turns a full stack into
// the end of the process. On these versions, the SDK activates none until the
// app asks for a scope, and no data of one request goes into the events of
// another request.
import { execFileSync, spawnSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { createServer as createTls } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { build } from "tsdown";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { updateFor } from "../src/fault";
import * as Mothtrap from "../src/index";
import { findServer } from "../src/server";
import type { MothtrapEvent, NodeOptions } from "../src/types";
import { fakeFetch, here, KEYS, type Sent } from "./helpers";

vi.mock("../src/fault", async (original) => ({
  ...(await original<typeof import("../src/fault")>()),
  NO_SCOPE: "Node has the CVE. Update Node to 22.22.0 or later",
}));

describe("updateFor", () => {
  test.each([
    ["18.0.0", "20.20.0"],
    ["18.20.8", "20.20.0"],
    ["19.9.0", "20.20.0"],
    ["20.0.0", "20.20.0"],
    ["20.19.6", "20.20.0"],
    ["20.20.0-rc.1", "20.20.0"],
    ["20.20.0", undefined],
    ["20.20.2", undefined],
    ["21.7.3", "22.22.0"],
    ["22.0.0-nightly20240101abc", "22.22.0"],
    ["22.12.0", "22.22.0"],
    ["22.21.1", "22.22.0"],
    ["22.22.0-nightly2025121012ab", "22.22.0"],
    ["22.22.0", undefined],
    ["22.22.1-rc.1", undefined],
    ["22.23.0-rc.1", undefined],
    ["23.11.1", "24.13.0"],
    ["24.0.0-pre", "24.13.0"],
    ["24.12.0", "24.13.0"],
    ["24.13.0", undefined],
    ["25.2.1", "25.3.0"],
    ["25.3.0", undefined],
    ["26.0.0-nightly2025110112ab", undefined],
    ["26.8.2", undefined],
  ])("Node %s needs %s", (version, update) => {
    expect(updateFor(version)).toBe(update);
  });
});

describe("a version of Node with the fault", () => {
  const closers: (() => unknown)[] = [];
  afterEach(async () => {
    await Mothtrap.close(0);
    for (const close of closers.splice(0)) await close();
    await vi.waitFor(() => expect(findServer().serves).toBe(false));
    vi.restoreAllMocks();
  });

  function start(options: NodeOptions = {}) {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { fetch, sent } = fakeFetch();
    Mothtrap.init({
      url: "https://errors.example.com",
      key: KEYS.server,
      fetch,
      globalHandlers: false,
      sendUserIp: false,
      ...options,
    });
    return { sent, log };
  }

  async function listen(server: Server, path?: string): Promise<string> {
    if (path) server.listen(path);
    else server.listen(0, "127.0.0.1");
    await once(server, "listening");
    closers.push(() => {
      server.close();
      server.closeAllConnections();
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async function events(sent: Sent[]): Promise<Record<string, MothtrapEvent>> {
    await Mothtrap.flush(2000);
    const all = sent.flatMap((request) => request.batch.items.map((item) => item.data));
    return Object.fromEntries(all.map((event) => [event.message!.formatted, event]));
  }

  const storage = () => (Mothtrap.getClient() as unknown as { storage?: unknown }).storage;

  /** /alice sets all the data of a scope and waits. The other paths set nothing. */
  const app: RequestListener = async (req, res) => {
    const name = req.url!.slice(1);
    if (name === "alice") {
      Mothtrap.setUser({ id: "alice" });
      Mothtrap.addBreadcrumb({ message: "alice pays" });
      Mothtrap.setTag("customer", "alice");
      Mothtrap.setTags({ plan: "gold" });
      Mothtrap.setContext("cart", { id: 7 });
      Mothtrap.setExtra("card", "alice");
      Mothtrap.setFingerprint(["alice"]);
      Mothtrap.setTransaction("alice");
    }
    await sleep(10);
    Mothtrap.captureMessage(name);
    res.end(name);
  };

  function expectClean(event: MothtrapEvent | undefined): void {
    expect(event).toBeDefined();
    for (const key of ["user", "breadcrumbs", "extra", "fingerprint", "transaction"] as const) {
      expect(event![key], key).toBeUndefined();
    }
    expect(event!.tags).toEqual({ service: "api" });
    expect(event!.contexts).not.toHaveProperty("cart");
  }

  // This test is the first one with data that the SDK ignores: the process gets the line one time.
  test("no data of a request goes into another event, and one line gives the solutions", async () => {
    const { sent, log } = start();
    Mothtrap.setTag("service", "api");
    const url = await listen(createServer(app));
    await Promise.all(["alice", "bob"].map((path) => fetch(`${url}/${path}`)));
    Mothtrap.captureMessage("later");
    const all = await events(sent);
    for (const name of ["alice", "bob", "later"]) expectClean(all[name]);
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0]![0]);
    for (const text of ["22.22.0", "CVE", "requestHandler()", "For a job", "withScope()"]) {
      expect(line).toContain(text);
    }
    // A second client of the same process does not write the line again.
    await listen(createServer(app));
    start();
    Mothtrap.setUser({ id: "alice" });
    expect(log).toHaveBeenCalledTimes(1);
  });

  test("the SDK makes no AsyncLocalStorage", async () => {
    const { sent } = start();
    const url = await listen(createServer(app));
    await fetch(`${url}/alice`);
    expect(channel("http2.server.stream.start").hasSubscribers).toBe(false);
    expect(storage()).toBeUndefined();
    expect((await events(sent)).alice).toBeDefined();
    Mothtrap.withScope(() => {});
    expect(storage()).toBeDefined();
  });

  test("errorHandler sends the data of the request with no AsyncLocalStorage", async () => {
    const { sent } = start();
    const handler = Mothtrap.errorHandler();
    const url = await listen(
      createServer((req, res) => handler(new Error("route"), req, res, () => res.end())),
    );
    await fetch(`${url}/orders/7`);
    await Mothtrap.flush(2000);
    expect(sent[0]!.batch.items[0]!.data.request!.url).toBe(`${url}/orders/7`);
    expect(storage()).toBeUndefined();
    expect(Mothtrap.getClient()!.currentRequest()).toBeUndefined();
  });

  test("the wrapper gives each request its scope", async () => {
    const { sent, log } = start();
    Mothtrap.setTag("service", "api");
    const url = await listen(createServer(Mothtrap.wrapRequestHandler(app)));
    await Promise.all(["alice", "bob"].map((path) => fetch(`${url}/${path}`)));
    const all = await events(sent);
    expect(all.alice!.user).toEqual({ id: "alice" });
    expect(all.alice!.transaction).toBe("alice");
    expect(all.alice!.tags).toEqual({ service: "api", customer: "alice", plan: "gold" });
    expect(all.alice!.request!.url).toBe(`${url}/alice`);
    expectClean(all.bob);
    expect(log).not.toHaveBeenCalled();
  });

  test("an event with no scope writes the line, but not in an app with a wrapper", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [wrapper, lines] of [
      [true, 0],
      [false, 1],
    ] as const) {
      // A new copy of the modules is a new process for the SDK.
      vi.resetModules();
      const fresh = await import("../src/index");
      const { fetch: sender } = fakeFetch();
      fresh.init({ url: "https://errors.example.com", key: KEYS.server, fetch: sender });
      const url = await listen(createServer(wrapper ? fresh.wrapRequestHandler(app) : app));
      // The start of an app with a wrapper: no request came before.
      fresh.captureMessage("start");
      expect(log).toHaveBeenCalledTimes(0);
      await fetch(url);
      fresh.captureMessage("job");
      expect(log).toHaveBeenCalledTimes(lines);
      await fresh.close(0);
    }
  });

  test("tags and contexts after the end of the connection do not go into the global scope", async () => {
    const { sent } = start();
    let done = () => {};
    const late = new Promise<void>((resolve) => {
      done = resolve;
    });
    const url = await listen(
      createServer((_req, res) => {
        res.setHeader("Connection", "close").end();
        // The connection is not in the list of handles then.
        setTimeout(() => {
          Mothtrap.setContext("cart", { email: "alice@example.com" });
          Mothtrap.setTag("customer", "alice");
          done();
        }, 50);
      }),
    );
    await fetch(url);
    await late;
    Mothtrap.captureMessage("next");
    const { next } = await events(sent);
    expect(next!.tags).toBeUndefined();
    expect(next!.contexts).not.toHaveProperty("cart");
  });

  test("tags and contexts go into the global scope until the first connection", async () => {
    const { sent } = start();
    const url = await listen(createServer(app));
    Mothtrap.setTag("service", "api");
    Mothtrap.setContext("deploy", { id: 1 });
    await fetch(`${url}/alice`);
    Mothtrap.setTag("late", "yes");
    const { alice } = await events(sent);
    expectClean(alice);
    expect(alice!.contexts!.deploy).toEqual({ id: 1 });
    Mothtrap.captureMessage("after");
    expect((await events(sent)).after!.tags).toEqual({ service: "api" });
  });

  const folder = mkdtempSync(join(tmpdir(), "mothtrap-fault-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  test("a server on a Unix socket is a server before its first request", async () => {
    const { sent } = start();
    await listen(createServer(app), join(folder, "app.sock"));
    Mothtrap.setUser({ id: "alice" });
    Mothtrap.captureMessage("global");
    expect((await events(sent)).global!.user).toBeUndefined();
  });

  test("a server with unref() is a server while a request is active", async () => {
    const { sent } = start();
    Mothtrap.setTag("service", "api");
    const pem = execFileSync(
      "openssl",
      "req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout - -out - -days 2 -subj /CN=a".split(
        " ",
      ),
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    const plain = createServer(app).unref();
    const tls = createTls({ key: pem, cert: pem }, app).unref();
    const url = await listen(plain);
    await fetch(`${url}/alice`);
    const secure = (await listen(tls)).replace("http:", "https:");
    const { get } = await import("node:https");
    await new Promise<void>((resolve) => {
      get(`${secure}/alice`, { rejectUnauthorized: false, agent: false }, (res) => {
        res.resume().on("end", resolve);
      });
    });
    Mothtrap.captureMessage("global");
    const all = await events(sent);
    expectClean(all.alice);
    expectClean(all.global);
  });

  test("a script keeps the global scope", async () => {
    const { sent, log } = start();
    Mothtrap.setUser({ id: "alice" });
    Mothtrap.setTransaction("import");
    Mothtrap.captureMessage("global");
    const { global } = await events(sent);
    expect(global!.user).toEqual({ id: "alice" });
    expect(global!.transaction).toBe("import");
    expect(log).not.toHaveBeenCalled();
  });
});

test("Bun before 1.5 shows nothing, so the SDK keeps no user outside of a scope", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const versions = Object.getOwnPropertyDescriptor(process, "versions")!;
  const load = async (bun: string) => {
    Object.defineProperty(process, "versions", { ...versions, value: { ...versions.value, bun } });
    vi.resetModules();
    return vi.importActual<typeof import("../src/fault")>("../src/fault");
  };
  try {
    expect(await load("1.5.0")).toMatchObject({ BLIND: false, NO_SCOPE: undefined });
    const old = await load("1.3.14");
    expect(old.BLIND).toBe(true);
    expect(old.NO_SCOPE).toContain("Bun 1.3.14");
    expect(old.NO_SCOPE).toContain("1.5.0");
    vi.doMock("../src/fault", () => old);
    const fresh = await import("../src/index");
    const { fetch, sent } = fakeFetch();
    fresh.init({ url: "https://errors.example.com", key: KEYS.server, fetch });
    fresh.setUser({ id: "alice" });
    fresh.setTag("service", "api");
    fresh.captureMessage("bun");
    await fresh.close(1000);
    const event = sent[0]!.batch.items[0]!.data;
    expect(event.user).toBeUndefined();
    expect(event.tags).toEqual({ service: "api" });
    expect(log).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(process, "versions", versions);
    log.mockRestore();
  }
});

// These scripts run on the Node of the test, with no mock. The CI has a version with the fault.
describe("a recursion with no end, in an app with only init()", () => {
  const folder = mkdtempSync(join(tmpdir(), "mothtrap-fault-"));
  let bundle = "";
  beforeAll(async () => {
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
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  test.each(["async (n) => { await f(n + 1); }", "(n) => { new Promise(() => {}); f(n + 1); }"])(
    "the catch of the app gets the error of %s",
    (recursion) => {
      const file = join(folder, "deep.mjs");
      writeFileSync(
        file,
        `
import { createServer } from "node:http";
import * as Mothtrap from ${JSON.stringify(bundle)};
Mothtrap.init({ url: "http://127.0.0.1:1", key: ${JSON.stringify(KEYS.server)} });
const f = ${recursion};
const report = Mothtrap.errorHandler();
const server = createServer(async (req, res) => {
  Mothtrap.setUser({ id: "alice" });
  Mothtrap.addBreadcrumb({ message: "alice pays" });
  try {
    await f(0);
  } catch (error) {
    Mothtrap.captureException(error);
    report(error, req, res, () => res.end(error.name));
  }
});
server.listen(0, "127.0.0.1", async () => {
  const names = [];
  for (let n = 0; n < 5; n++) {
    names.push(await (await fetch("http://127.0.0.1:" + server.address().port)).text());
  }
  console.log(names.join());
  process.exit(0);
});
`,
      );
      const { status, stdout } = spawnSync(process.execPath, [file], {
        encoding: "utf8",
        env: { ...process.env, NODE_OPTIONS: "" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe(Array(5).fill("RangeError").join());
    },
  );
});
