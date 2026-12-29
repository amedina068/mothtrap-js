// The automatic breadcrumbs of a process: the console and the outgoing requests.
import { createServer, get, type IncomingMessage, request } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { urlToHttpOptions } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { safeUrl, watchConsole, watchHttp } from "../src/breadcrumbs";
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
    get(
      { ...(url ? urlToHttpOptions(new URL(url)) : {}), ...options },
      (response: IncomingMessage) => {
        response.resume();
        response.on("end", resolve);
      },
    ).on("error", () => resolve());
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
    ["https://a.test/dl/dGhpcyBpcyBhIHNlY3JldCB0b2tlbjE=", "https://a.test/dl/[Filtered]"],
    ["https://a.test/dl/dGhpcyBpcyBhIHNlY3JldCB0b2tlbg%3D%3D/x", "https://a.test/dl/[Filtered]/x"],
    ["https://a.test/users/ana@example.com/orders", "https://a.test/users/[Filtered]/orders"],
    ["https://a.test/users/ana%40example.com", "https://a.test/users/[Filtered]"],
    ["https://a.test/npm/lodash@4.17.21/index.js", "https://a.test/npm/lodash@4.17.21/index.js"],
    ["https://a.test/@vue/runtime-core", "https://a.test/@vue/runtime-core"],
    ["https://a.test/s;jsessionid=1A530637289A/x", "https://a.test/s;jsessionid=[Filtered]"],
    ["https://a.test/hook/a1b2c3d4-e5f6a7b8-c9d0e1f2-a3b4c5d6", "https://a.test/hook/[Filtered]"],
    [
      `https://a.test/${"a/".repeat(1000)}aB3dE5gH7jK9mN1pQ3sT5vW7/x`,
      `https://a.test/${"a/".repeat(1000)}[Filtered]/x`,
    ],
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

  test("the URL of the SDK, a tunnel and a proxy", async () => {
    const base = await target();
    const port = Number(new URL(base).port);
    const urls: unknown[] = [];
    const scope = {};
    const stop = watchHttp(
      `http://LocalHost:${port}/api/ingest/v1/batch`,
      () => scope,
      (crumb) => urls.push(crumb.data?.url),
    );
    await ask(`http://localhost:${port}/api/ingest/v1/batch`, { family: 4 });
    // A tunnel through a proxy has the request of the app inside.
    await new Promise<void>((resolve) => {
      request({ port, host: "127.0.0.1", method: "CONNECT", path: "shop.test:443" })
        .on("connect", (_response, socket) => {
          socket.destroy();
          resolve();
        })
        .on("error", () => resolve())
        .end();
    });
    // A request to a proxy has the full URL as its path.
    await ask("", { port, host: "127.0.0.1", path: "http://shop.test/cart?token=1" });
    stop();
    expect(urls).toEqual(["http://shop.test/cart"]);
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

// The SDK keeps an automatic breadcrumb only in a request or in withScope().
const job = <T>(run: () => Promise<T>) => Mothtrap.withScope(run);

describe("the console", () => {
  test("a line with no scope reads no value", () => {
    // Node changes the list of values after the call.
    const calls: unknown[] = [];
    const add = (...[method, args, scope]: [string, unknown[], object]) =>
      void calls.push([method, [...args], scope]);
    const stop = watchConsole(["error"], () => undefined, add);
    closers.push(stop);
    console.error("a", { b: 1 });
    expect(calls).toEqual([]);
    stop();
    const scope = {};
    closers.push(watchConsole(["error"], () => scope, add));
    console.error("a", 1);
    expect(calls).toEqual([["error", ["a", 1], scope]]);
  });

  test("the search for the channels writes nothing and leaves the console as before", () => {
    const write = vi.mocked(process.stderr.write);
    const out = vi.mocked(process.stdout.write);
    write.mockClear();
    out.mockClear();
    start();
    console.error("after");
    expect(write).toHaveBeenCalledTimes(1);
    expect(out).not.toHaveBeenCalled();
  });

  test("a sensitive key in a text: the console, a message and an error", async () => {
    const sent = start({ contextLines: 0 });
    const body = JSON.stringify({ email: "a", password: "hunter2" });
    Mothtrap.withScope(() => {
      console.error("login failed", body);
      console.error("password:", "hunter2");
      Mothtrap.captureException(new Error(`bad ${body}`, { cause: "X-Api-Key: hunter2" }));
      Mothtrap.captureMessage(`bad ${body}`);
      Mothtrap.captureMessage("password={value} for {user}", "error", {
        params: { value: "hunter2", user: "bob" },
      });
    });
    const all = await events(sent);
    expect(JSON.stringify(all)).not.toContain("hunter2");
    const clean = 'bad {"email":"a","password":"[Filtered]"}';
    expect(all[0]?.exceptions?.map((item) => item.message)).toEqual([
      clean,
      "Non-Error value: X-Api-Key: [Filtered]",
    ]);
    expect(all[1]?.message).toEqual({ formatted: clean });
    expect(all[2]?.message).toEqual({
      formatted: "password=[Filtered] for bob",
      template: "password={value} for {user}",
      params: ["[Filtered]", "bob"],
    });
  });

  test("a parameter of a URL in a field of an error", async () => {
    const sent = start();
    const code = "https://a.test/cb?code=hunter2&a=1";
    Mothtrap.captureException(Object.assign(new Error("x"), { code }));
    const [event] = await events(sent);
    expect(event?.contexts?.exception).toEqual({
      code: "https://a.test/cb?code=[Filtered]&a=1",
    });
  });

  test("ignoreErrors reads the text of the app, and scrub: false and scrubAllow keep it", async () => {
    const text = "token=abc failed";
    const ignored = start({ ignoreErrors: ["token=abc"] });
    Mothtrap.captureException(new Error(text));
    expect(await events(ignored)).toEqual([]);
    for (const options of [{ scrub: false }, { scrubAllow: ["token"] }]) {
      const sent = start(options);
      Mothtrap.captureException(new Error(text));
      Mothtrap.captureMessage(text);
      const [first, second] = await events(sent);
      expect([first?.exceptions?.[0]?.message, second?.message?.formatted]).toEqual([text, text]);
    }
  });

  test("warn and error by default, with the scrub", async () => {
    const sent = start();
    const [warn, error, ...others] = await job(async () => {
      console.log("no");
      console.debug("no");
      console.warn("careful", { password: "p", n: 1 }, 5);
      console.error(new TypeError("bad"), "Bearer abc123def456", "x".repeat(5000));
      return crumbs(sent);
    });
    expect(others).toEqual([]);
    expect(warn).toEqual({
      ...{ type: "debug", category: "console", level: "warning" },
      message: 'careful {"password":"[Filtered]","n":1} 5',
    });
    expect(error?.message).toMatch(/^TypeError: bad Bearer \[Filtered\] x+\.\.\.$/);
    expect(error?.message?.length).toBeLessThanOrEqual(1024);
  });

  test("the option chooses the methods, and the line still goes out", async () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const sent = start({ breadcrumbs: { console: ["log"], http: false } });
    await job(async () => {
      console.log("one %s", "two");
      console.warn("no");
      expect(await crumbs(sent)).toHaveLength(1);
    });
    expect(out).toHaveBeenCalledWith("one two\n", expect.anything());
    const all = start({ breadcrumbs: { console: true } });
    await job(async () => {
      for (const name of ["log", "info", "debug", "warn", "error"] as const) console[name](name);
      expect((await crumbs(all)).map((crumb) => crumb.level)).toEqual([
        ...["info", "info", "debug", "warning", "error"],
      ]);
    });
    const one = start({ breadcrumbs: { console: "warn" as never } });
    await job(async () => {
      console.warn("a");
      console.error("b");
      expect((await crumbs(one)).map((crumb) => crumb.message)).toEqual(["a"]);
    });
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
    await job(async () => {
      expect(() => console.error(inspected)).not.toThrow();
      expect(await crumbs(sent)).toEqual([
        expect.objectContaining({ message: '{"a":"[Getter]","b":"[Getter]"}' }),
      ]);
    });
  });

  test("a log line of the SDK makes no breadcrumb", async () => {
    const sent = start({ debug: true, breadcrumbs: { console: true } });
    await job(async () => {
      Mothtrap.captureMessage("one");
      await Mothtrap.flush(1000);
      expect(await crumbs(sent)).toEqual([]);
    });
  });

  test("a hook that logs makes one breadcrumb, and a hook that throws does not reach the app", async () => {
    let fail = false;
    const sent = start({
      beforeBreadcrumb: (crumb) => {
        console.warn("from the hook");
        if (fail) throw new Error("bug");
        return crumb;
      },
    });
    await job(async () => {
      console.warn("a");
      fail = true;
      expect(() => console.warn("b")).not.toThrow();
      expect((await crumbs(sent)).map((crumb) => crumb.message)).toEqual(["a"]);
    });
  });

  test("close keeps a wrapper that the app put on top", async () => {
    const original = console.warn;
    start();
    const under = console.warn;
    const mine = vi.fn((...args: unknown[]) => under.apply(console, args));
    console.warn = mine;
    await Mothtrap.close(0);
    expect(console.warn).toBe(mine);
    expect(() => console.warn("x")).not.toThrow();
    expect(mine).toHaveBeenCalledTimes(1);
    console.warn = original;
  });

  // A queue consumer, a cron job or a worker thread can run two jobs, one after the other.
  test("with no scope, the next job never gets the line or the request of a job", async () => {
    const sent = start();
    expect(findServer().serves).toBe(false);
    console.error("card declined for ana@example.com");
    await ask("http://127.0.0.1:9/customers/ana");
    Mothtrap.addBreadcrumb({ message: "of the app" });
    expect((await crumbs(sent)).map((crumb) => crumb.message)).toEqual(["of the app"]);
    await job(async () => console.error("in a scope"));
    await job(async () => {
      console.error("next");
      const messages = (await crumbs(sent)).map((crumb) => crumb.message);
      expect(messages).toEqual(["of the app", "next"]);
    });
  });

  test("a client that is off reads nothing", async () => {
    start();
    const client = Mothtrap.getClient()!;
    client.transport.disabled = "the key";
    const read = vi.spyOn(client as any, "record");
    await job(async () => console.warn("x"));
    expect(read).not.toHaveBeenCalled();
  });
});

describe("the automatic data never costs the data of the app", () => {
  test("an automatic breadcrumb never takes the place of one of the app", async () => {
    const sent = start();
    const auto = (count: number) => {
      for (let i = 0; i < count; i++) console.warn(`auto ${i}`);
    };
    for (let i = 0; i < 10; i++) Mothtrap.addBreadcrumb({ message: `mine ${i}` });
    let all = await job(async () => {
      auto(80);
      return crumbs(sent);
    });
    expect(all).toHaveLength(50);
    expect(all.slice(0, 10).map((crumb) => crumb.message)).toEqual(
      Array.from({ length: 10 }, (_, i) => `mine ${i}`),
    );
    expect(all.at(-1)?.message).toBe("auto 79");
    for (let i = 10; i < 70; i++) Mothtrap.addBreadcrumb({ message: `mine ${i}` });
    all = await job(async () => {
      auto(1);
      return crumbs(sent);
    });
    expect(all.map((crumb) => crumb.message)).toEqual(
      Array.from({ length: 50 }, (_, i) => `mine ${i + 20}`),
    );
  });

  test("an event of more than 1 MiB first loses the automatic data", async () => {
    const wide = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, "\u4e16".repeat(1000)]));
    // The rules have a limit for one event, and it is smaller than 1 MiB.
    const sent = start({ sendErrorProperties: true, scrub: false });
    const mine = wide(80);
    Mothtrap.addBreadcrumb({ message: "mine" });
    Mothtrap.setExtra("mine", mine);
    for (const name of ["a", "b", "c"]) Mothtrap.setContext(name, wide(80));
    Mothtrap.setUser({ id: 1, plan: "pro", ...wide(90), data: { mine: 1 } });
    await job(async () => {
      for (let i = 0; i < 60; i++) console.warn("\u4e16".repeat(1000));
      Mothtrap.captureException(Object.assign(new Error("x"), { text: "x".repeat(2_000_000) }));
    });
    const [event] = await events(sent);
    expect(event?.extra).toEqual({ mine });
    for (const name of ["a", "b", "c"])
      expect(Object.keys(event?.contexts?.[name] ?? {})).toHaveLength(80);
    expect(event?.breadcrumbs?.map((crumb) => crumb.message)).toEqual(["mine"]);
    expect(event?.user).toEqual({ id: "1", data: { mine: 1 } });
  });
});
