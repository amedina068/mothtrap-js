// The automatic breadcrumbs of a process: the console and the outgoing requests.
import { createServer, get, type IncomingMessage, request } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { safeUrl } from "../src/breadcrumbs";
import * as Mothtrap from "../src/index";
import { findServer } from "../src/server";
import type { MothtrapEvent, NodeOptions } from "../src/types";
import { fakeFetch, KEYS, type Sent } from "./helpers";

// The automatic scope of each version of Node. fault.test.ts has the versions with the fault.
vi.mock("../src/fault", () => ({ NO_SCOPE: undefined, BLIND: false }));

const closers: (() => unknown)[] = [];
const native = { ...console };
// The lines of these tests do not go to the terminal.
const quiet = () => vi.spyOn(process.stderr, "write").mockImplementation(() => true);
beforeEach(() => {
  quiet();
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  // Vitest has its own console. The SDK reads the calls of the console of Node.
  const { Console } = require("node:console");
  const real = new Console({ stdout: process.stdout, stderr: process.stderr });
  for (const name of ["log", "info", "debug", "warn", "error"] as const) console[name] = real[name];
});
afterEach(async () => {
  await Mothtrap.close(0);
  for (const close of closers.splice(0)) await close();
  Object.assign(console, native);
  vi.restoreAllMocks();
  await vi.waitFor(() => expect(findServer().serves).toBe(false));
});

function start(options: NodeOptions = {}): Sent[] {
  const { fetch: send, sent } = fakeFetch();
  Mothtrap.init({
    url: "https://errors.example.com",
    key: KEYS.server,
    fetch: send,
    globalHandlers: false,
    ...options,
  });
  return sent;
}

async function events(sent: Sent[]): Promise<MothtrapEvent[]> {
  await Mothtrap.flush(2000);
  return sent.flatMap((batch) => batch.batch.items.map((item) => item.data));
}
/** The breadcrumbs of the last event, with no time. */
async function crumbs(sent: Sent[]) {
  Mothtrap.captureMessage("end");
  const all = await events(sent);
  return (all.at(-1)?.breadcrumbs ?? []).map(({ timestamp: _, ...crumb }) => {
    if (crumb.data) {
      expect(crumb.data.duration_ms).toBeGreaterThanOrEqual(0);
      const { duration_ms: __, ...data } = crumb.data;
      return { ...crumb, data };
    }
    return crumb;
  });
}

/** A server that answers with the status in the path. */
async function target(): Promise<string> {
  const server = createServer(async (req, res) => {
    if (req.url?.startsWith("/break")) return void res.destroy();
    if (req.url?.startsWith("/slow")) await sleep(Math.random() * 20);
    res.statusCode = Number(/^\/(\d{3})$/.exec(req.url ?? "")?.[1] ?? 200);
    res.end("x");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const ask = (url: string, options = {}) =>
  new Promise<void>((resolve) => {
    get(url, options, (response: IncomingMessage) => {
      response.resume();
      response.on("end", resolve);
    }).on("error", () => resolve());
  });

const http = (category: string, url: string, status?: number, level = "info") => ({
  ...{ type: "http", category, level },
  data: { method: "GET", url, ...(status ? { status_code: status } : {}) },
});

describe("safeUrl", () => {
  test.each([
    ["https://ana:pw@a.test/x?token=1#f", "https://a.test/x"],
    ["https://a.test/orders/7", "https://a.test/orders/7"],
    [
      "https://a.test/o/3f2504e0-4f89-41d3-9a0c-0305e82c3301/x",
      "https://a.test/o/3f2504e0-4f89-41d3-9a0c-0305e82c3301/x",
    ],
    ["https://hooks.test/T0/B0/aB3dE5gH7jK9mN1pQ3sT5vW7", "https://hooks.test/T0/B0/[Filtered]"],
    [
      "https://api.test/bot123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11/send",
      "https://api.test/[Filtered]/send",
    ],
    ["https://a.test/k/0123456789abcdef0123456789abcdef", "https://a.test/k/[Filtered]"],
    [
      "https://a.test/the-10-best-comics-of-the-year-2024",
      "https://a.test/the-10-best-comics-of-the-year-2024",
    ],
    ["https://a.test/card/4242424242424242", "https://a.test/card/[Filtered]"],
  ])("%s", (url, expected) => expect(safeUrl(url)).toBe(expected));
});

describe("the outgoing requests", () => {
  test("node:http and fetch: the method, the URL, the status and the time", async () => {
    const base = await target();
    const sent = start({ breadcrumbs: { console: false } });
    // A server is in this process, so the code needs a scope.
    const out = await Mothtrap.withScope(async () => {
      await ask(`${base}/a?secret=1`, { auth: "ana:pw" });
      await ask(`${base}/404`);
      await ask(`${base}/500`);
      await ask(`${base}/break`);
      await (await fetch(`${base}/f?secret=1#x`)).text();
      await (await fetch(`${base}/503`)).text();
      await fetch(`${base}/break`).catch(() => {});
      return crumbs(sent);
    });
    expect(out).toEqual([
      http("http", `${base}/a`, 200),
      http("http", `${base}/404`, 404, "warning"),
      http("http", `${base}/500`, 500, "error"),
      http("http", `${base}/break`, undefined, "error"),
      http("fetch", `${base}/f`, 200),
      http("fetch", `${base}/503`, 503, "error"),
      http("fetch", `${base}/break`, undefined, "error"),
    ]);
  });

  test("the breadcrumb comes before the callback of the app", async () => {
    const base = await target();
    const sent = start();
    await Mothtrap.withScope(
      () =>
        new Promise<void>((resolve) => {
          request(`${base}/b`, { method: "POST" }, (response) => {
            Mothtrap.captureMessage("in the callback");
            response.resume().on("end", resolve);
          }).end();
        }),
    );
    const [event] = await events(sent);
    expect(event?.breadcrumbs?.[0]?.data).toMatchObject({ method: "POST", status_code: 200 });
  });

  test("the requests of the SDK make no breadcrumb", async () => {
    const base = await target();
    const { fetch: _, ...options } = { fetch: undefined };
    Mothtrap.init({ ...options, url: base, key: KEYS.server, globalHandlers: false });
    const seen: unknown[] = [];
    Mothtrap.getClient()!.options.beforeBreadcrumb = (crumb) => {
      seen.push(crumb);
      return crumb;
    };
    await Mothtrap.withScope(async () => {
      Mothtrap.captureMessage("one");
      await Mothtrap.flush(1000);
      await ask(`${base}/mine`);
    });
    expect(seen).toHaveLength(1);
  });

  test("400 requests at the same time: each breadcrumb goes to its own request", async () => {
    const base = await target();
    const sent = start({ maxQueueSize: 1000 });
    const app = createServer(async (req, res) => {
      const id = req.url!.slice(1);
      console.warn(`line ${id}`);
      await Promise.all([
        ask(`${base}/slow/http/${id}?q=${id}`),
        fetch(`${base}/slow/fetch/${id}`),
      ]);
      console.error(`end ${id}`);
      Mothtrap.captureMessage(id);
      res.end();
    });
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
    closers.push(() => {
      app.closeAllConnections();
      app.close();
    });
    const at = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    // These requests of the test are not in a scope.
    await Promise.all(Array.from({ length: 400 }, (_, n) => ask(`${at}/id${n}`, { agent: false })));
    const all = await events(sent);
    expect(all).toHaveLength(400);
    for (const { message, breadcrumbs = [] } of all) {
      const id = message!.formatted;
      const texts = breadcrumbs.map((crumb) => crumb.message ?? String(crumb.data?.url));
      expect([...texts].sort()).toEqual(
        [`end ${id}`, `${base}/slow/fetch/${id}`, `${base}/slow/http/${id}`, `line ${id}`].sort(),
      );
      expect(texts[0]).toBe(`line ${id}`);
      expect(texts[3]).toBe(`end ${id}`);
    }
  });

  test("a request in a server with no scope makes no breadcrumb and no log line", async () => {
    const base = await target();
    const sent = start();
    const error = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await ask(`${base}/x`);
    expect(await crumbs(sent)).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });
});

describe("the console", () => {
  test("warn and error by default, with the scrub", async () => {
    const sent = start();
    console.log("no");
    console.debug("no");
    console.warn("careful", { password: "p", n: 1 }, 5);
    console.error(new TypeError("bad"), "Bearer abc123def456", "x".repeat(5000));
    const [warn, error, ...others] = await crumbs(sent);
    expect(others).toEqual([]);
    expect(warn).toEqual({
      ...{ type: "debug", category: "console", level: "warning" },
      message: 'careful {"password":"[Filtered]","n":1} 5',
    });
    expect(error?.message).toMatch(/^TypeError: bad \[Filtered\] x+\.\.\.$/);
    expect(error?.message?.length).toBeLessThanOrEqual(1024);
  });

  test("the option chooses the methods, and the line still goes out", async () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const sent = start({ breadcrumbs: { console: ["log"], http: false } });
    console.log("one %s", "two");
    console.warn("no");
    expect(await crumbs(sent)).toHaveLength(1);
    expect(out).toHaveBeenCalledWith("one two\n", expect.anything());
    const all = start({ breadcrumbs: { console: true } });
    for (const name of ["log", "info", "debug", "warn", "error"] as const) console[name](name);
    expect((await crumbs(all)).map((crumb) => crumb.level)).toEqual([
      ...["info", "info", "debug", "warning", "error"],
    ]);
  });

  test("false turns them off, and close removes the listeners", async () => {
    const before = { ...console };
    const base = await target();
    for (const breadcrumbs of [false, { console: false, http: false }]) {
      const sent = start({ breadcrumbs });
      expect({ ...console }).toEqual(before);
      await Mothtrap.withScope(async () => {
        console.error("x");
        await ask(base);
        expect(await crumbs(sent)).toEqual([]);
      });
    }
    start();
    await Mothtrap.close(0);
    expect({ ...console }).toEqual(before);
  });

  test("a value that logs, or that throws, does not break the console", async () => {
    const sent = start();
    const bad = {
      get a() {
        console.error("in the getter");
        return 1;
      },
      get b() {
        throw new Error("of the app");
      },
    };
    const inspected = Object.assign(bad, {
      [Symbol.for("nodejs.util.inspect.custom")]: () => "bad",
    });
    expect(() => console.error(inspected)).not.toThrow();
    expect(await crumbs(sent)).toHaveLength(1);
  });

  test("a log line of the SDK makes no breadcrumb", async () => {
    const sent = start({ debug: true, breadcrumbs: { console: true } });
    Mothtrap.captureMessage("one");
    await Mothtrap.flush(1000);
    expect(await crumbs(sent)).toEqual([]);
  });
});

describe("the automatic data never costs the data of the app", () => {
  test("an automatic breadcrumb never takes the place of one of the app", async () => {
    const sent = start();
    for (let i = 0; i < 10; i++) Mothtrap.addBreadcrumb({ message: `mine ${i}` });
    for (let i = 0; i < 80; i++) console.warn(`auto ${i}`);
    let all = await crumbs(sent);
    expect(all).toHaveLength(50);
    expect(all.slice(0, 10).map((crumb) => crumb.message)).toEqual(
      Array.from({ length: 10 }, (_, i) => `mine ${i}`),
    );
    expect(all.at(-1)?.message).toBe("auto 79");
    for (let i = 10; i < 70; i++) Mothtrap.addBreadcrumb({ message: `mine ${i}` });
    console.warn("auto");
    all = await crumbs(sent);
    expect(all.map((crumb) => crumb.message)).toEqual(
      Array.from({ length: 50 }, (_, i) => `mine ${i + 20}`),
    );
  });

  test("an event of more than 1 MiB first loses the automatic data", async () => {
    const wide = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, "\u4e16".repeat(1000)]));
    const sent = start({ sendErrorProperties: true });
    const mine = wide(80);
    Mothtrap.addBreadcrumb({ message: "mine" });
    for (let i = 0; i < 60; i++) console.warn("\u4e16".repeat(1000));
    Mothtrap.setExtra("mine", mine);
    for (const name of ["a", "b", "c"]) Mothtrap.setContext(name, wide(80));
    Mothtrap.setUser({ id: 1, plan: "pro", ...wide(90), data: { mine: 1 } });
    Mothtrap.captureException(Object.assign(new Error("x"), { text: "x".repeat(2_000_000) }));
    const [event] = await events(sent);
    expect(event?.extra).toEqual({ mine });
    for (const name of ["a", "b", "c"])
      expect(Object.keys(event?.contexts?.[name] ?? {})).toHaveLength(80);
    expect(event?.breadcrumbs?.map((crumb) => crumb.message)).toEqual(["mine"]);
    expect(event?.user).toEqual({ id: 1, data: { mine: 1 } });
  });
});
