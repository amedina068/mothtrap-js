// A bundler, or a mix of ESM and CommonJS, can load the package two times in one process.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type * as Sdk from "../src/index";
import type { NodeOptions } from "../src/types";
import { fakeFetch, KEYS } from "./helpers";

const KEY = Symbol.for("mothtrap.node.v1");
const slot = globalThis as { [KEY]?: unknown };

let used: (typeof Sdk)[] = [];
async function copy(): Promise<typeof Sdk> {
  vi.resetModules();
  const sdk = await import("../src/index");
  used.push(sdk);
  return sdk;
}

function app(options: NodeOptions = {}) {
  const { fetch, sent } = fakeFetch();
  const base = { url: "https://errors.example.com", key: KEYS.server, globalHandlers: false };
  return {
    options: { ...base, fetch, ...options } as NodeOptions,
    events: () => sent.flatMap((request) => request.batch.items.map((item) => item.data)),
  };
}

let lines: unknown[][];
beforeEach(() => {
  delete slot[KEY];
  lines = [];
  for (const level of ["warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args));
});
afterEach(async () => {
  for (const sdk of used) await sdk.close(0);
  used = [];
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("two copies of the package", () => {
  test("a copy with no init uses the client and the scope of the other copy", async () => {
    const [a, b] = [await copy(), await copy()];
    const { options, events } = app();
    const client = a.init(options);
    expect(b.getClient()).toBe(client);
    await a.withScope(async () => {
      b.setUser({ id: 7 });
      a.setTag("from", "a");
      await null;
      b.captureException(new Error("b"));
    });
    a.captureException(new Error("a"));
    expect(await b.flush(1000)).toBe(true);
    expect(events()).toMatchObject([{ user: { id: "7" }, tags: { from: "a" } }, {}]);
    expect(events()[1]).not.toHaveProperty("user");
    expect(lines).toEqual([]);
  });

  test("two apps that each call init keep their own client", async () => {
    const [a, b] = [await copy(), await copy()];
    const [first, second] = [app(), app()];
    const one = a.init(first.options);
    const two = b.init(second.options);
    expect([a.getClient(), b.getClient()]).toEqual([one, two]);
    a.captureException(new Error("a"));
    b.captureException(new Error("b"));
    await b.close(1000);
    // After its close, an app does not send to the project of the other app.
    expect(b.getClient()).toBeUndefined();
    b.captureException(new Error("late"));
    expect(a.captureException(new Error("a2"))).toBeDefined();
    await a.flush(1000);
    expect(first.events().map((event) => event.exceptions![0]!.message)).toEqual(["a", "a2"]);
    expect(second.events().map((event) => event.exceptions![0]!.message)).toEqual(["b"]);
  });

  test("a copy with no init does not close the client of the app", async () => {
    const [a, b] = [await copy(), await copy()];
    const { options, events } = app();
    a.init(options);
    b.captureException(new Error("b"));
    expect(await b.flush(1000)).toBe(true);
    expect(await b.close(1000)).toBe(true);
    a.captureException(new Error("a"));
    b.captureException(new Error("b"));
    await a.flush(1000);
    expect(events()).toHaveLength(3);
  });

  test("after close, no copy sends", async () => {
    const [a, b] = [await copy(), await copy()];
    a.init(app().options);
    await a.close(1000);
    expect(b.getClient()).toBeUndefined();
    expect(a.captureException(new Error("a"))).toBeUndefined();
    expect(b.captureException(new Error("b"))).toBeUndefined();
    expect(lines).toEqual([]);
  });

  test("a value of another version or a frozen global object is no fault", async () => {
    for (const value of [null, 1, "x", {}, { client: {} }, Object.freeze({})]) {
      slot[KEY] = value;
      const [a, b] = [await copy(), await copy()];
      expect(b.captureException(new Error("early"))).toBeUndefined();
      expect(a.init(app().options)).toBeDefined();
      expect(a.captureException(new Error("a"))).toBeDefined();
      b.captureException(new Error("b"));
      await a.close(1000);
    }
  });
});

describe("a capture with no init", () => {
  test("gives one line for the process", async () => {
    const [a, b] = [await copy(), await copy()];
    expect(a.captureException(new Error("x"))).toBeUndefined();
    expect(b.captureMessage("x")).toBeUndefined();
    a.errorHandler()(new Error("x"), { headers: {} }, {}, () => {});
    expect(lines).toEqual([[expect.stringMatching(/^\[mothtrap\] .*init\(\)/)]]);
  });

  test("gives no line with enabled: false, after close, or with a known HTTP status", async () => {
    const [a, b] = [await copy(), await copy()];
    a.errorHandler()({ status: 404 }, { headers: {} }, {}, () => {});
    a.init({ enabled: false });
    a.captureException(new Error("x"));
    b.captureException(new Error("x"));
    delete slot[KEY];
    vi.stubEnv("MOTHTRAP_ENABLED", "false");
    (await copy()).captureException(new Error("x"));
    expect(lines).toEqual([]);
  });

  test("a console that throws and a full stack never stop the app", async () => {
    const a = await copy();
    vi.spyOn(console, "warn").mockImplementation(() => {
      throw new Error("no console");
    });
    expect(a.captureException(new Error("x"))).toBeUndefined();
    delete slot[KEY];
    const b = await copy();
    let count = 0;
    const deep = (): void => {
      count++;
      try {
        deep();
      } finally {
        b.captureException(new Error("x"));
      }
    };
    expect(deep).toThrow(RangeError);
    expect(count).toBeGreaterThan(100);
  });
});
