import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Mothtrap from "../src/index";
import { SDK_VERSION } from "../src/version";
import { KEYS, makeClient, sentEvents, thrown } from "./helpers";

afterEach(async () => {
  await Mothtrap.close(0);
});

describe("captureException", () => {
  test("it sends one valid event with the exception and the frames", async () => {
    const { client, sent } = makeClient({ release: "shop@1.0.0", environment: "production" });
    const id = client.captureException(thrown("Card declined"));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const [event] = await sentEvents(client, sent);
    expect(sent[0].batch.items[0]).toMatchObject({ type: "event", id });
    expect(event).toMatchObject({
      level: "error",
      platform: "javascript",
      release: "shop@1.0.0",
      environment: "production",
      exceptions: [
        { type: "Error", message: "Card declined", mechanism: { type: "generic", handled: true } },
      ],
      request: { url: "http://localhost:3000/" },
      contexts: { runtime: { name: "browser" } },
    });
    expect(event.exceptions?.[0].frames?.length).toBeGreaterThan(0);
    expect(event.request?.headers?.["User-Agent"]).toContain("jsdom");
    expect(sent[0].batch.sdk).toEqual({
      name: "mothtrap.javascript.browser",
      version: SDK_VERSION,
      packages: [{ name: "npm:@mothtrap/browser", version: SDK_VERSION }],
    });
  });

  test("it sends the debug ids of the files in the stack", async () => {
    const registry = globalThis as { __mothtrapDebugIds?: Record<string, string> };
    const url = "https://shop.example.com/build/assets/app-3f9c2a1b.js";
    const debug_id = "85314830-023f-5cf1-a267-535f4e37bb17";
    const error = new Error("minified");
    error.stack = `Error: minified\n    at p2t (${url}:262:312077)`;
    try {
      registry.__mothtrapDebugIds = {
        [`Error\n    at ${url}:1:40`]: debug_id,
        "Error\n    at https://shop.example.com/build/assets/other.js:1:40": debug_id,
      };
      const { client, sent } = makeClient();
      client.captureException(error);
      client.captureException(thrown("no id"));
      client.captureMessage("no stack");
      const [first, ...others] = await sentEvents(client, sent);
      expect(first!.debug_meta).toEqual({
        images: [{ type: "sourcemap", code_file: url, debug_id }],
      });
      for (const event of others) expect(event).not.toHaveProperty("debug_meta");
    } finally {
      delete registry.__mothtrapDebugIds;
    }
  });

  describe("the debug ids of an event that changes after the capture", () => {
    const registry = globalThis as { __mothtrapDebugIds?: Record<string, unknown> };
    const site = "https://shop.example.com/build/assets";
    const app = `${site}/app-3f9c2a1b.js`;
    const old = `${site}/vendor-CyK3x9aQ.js`;
    const debug_id = "85314830-023f-5cf1-a267-535f4e37bb17";
    // The last frame of the large stack is the only one of its file.
    const large = (frames: number) =>
      Object.assign(new Error("large"), {
        stack: `Error: large\n${`    at f (${app}:1:2)\n`.repeat(frames - 1)}    at g (${old}:1:2)`,
      });
    beforeEach(() => {
      registry.__mothtrapDebugIds = {
        [`Error\n    at ${app}:1:40`]: debug_id,
        [`Error\n    at ${old}:1:40`]: debug_id,
      };
    });
    afterEach(() => {
      delete registry.__mothtrapDebugIds;
    });
    const files = (event: any) => event.debug_meta?.images.map((image: any) => image.code_file);

    test("beforeSend changes a path or removes the frames", async () => {
      const seen: unknown[] = [];
      const { client, sent } = makeClient({
        beforeSend: (event) => {
          seen.push(event.debug_meta);
          const [exception] = event.exceptions!;
          if (event.level === "warning") delete exception!.frames;
          else if (event.level === "info") exception!.frames = [];
          else for (const frame of exception!.frames!) frame.abs_path = "/app.js";
          return event;
        },
      });
      client.captureException(large(3));
      client.captureException(large(3), { level: "warning" });
      client.captureException(large(3), { level: "info" });
      const events = await sentEvents(client, sent);
      expect(events).toHaveLength(3);
      expect(JSON.stringify(events)).not.toContain("debug_meta");
      expect(seen).toEqual([undefined, undefined, undefined]);
    });

    test("beforeSend gives a frozen event", async () => {
      const { client, sent } = makeClient({
        beforeSend: (event) => {
          Object.freeze(event.exceptions![0]!.frames);
          return Object.freeze({ ...event });
        },
      });
      client.captureException(large(3));
      const [event] = await sentEvents(client, sent);
      expect(files(event)).toEqual([app, old]);
    });

    test("an event that is too large loses its oldest frames", async () => {
      const { client, sent } = makeClient();
      client.captureException(large(80));
      // Four contexts of 300 KiB each.
      const wide = Array.from({ length: 20 }, () => Array(15).fill("x".repeat(1000)));
      for (const name of ["a", "b", "c", "d"]) client.setContext(name, { wide });
      client.captureException(large(80));
      const [all, cut] = await sentEvents(client, sent);
      expect(files(all)).toEqual([app, old]);
      expect(cut!.exceptions![0]!.frames).toHaveLength(50);
      expect(files(cut)).toEqual([app]);
    });

    test("a page that closes sends 10 frames", async () => {
      const { client, sent } = makeClient();
      // More than the 30 KiB of a request of a page that closes.
      client.captureException(large(240));
      client.transport.flushQueue(true);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      const event = sent[0]!.batch.items[0]!.data;
      expect(event.exceptions?.[0]?.frames).toHaveLength(10);
      expect(files(event)).toEqual([app]);
    });

    test("a value of another script does not stop the event", async () => {
      registry.__mothtrapDebugIds = { [`Error\n    at ${app}:1:40`]: 1n };
      const { client, sent } = makeClient();
      client.captureException(large(3));
      const [event] = await sentEvents(client, sent);
      expect(event).not.toHaveProperty("debug_meta");
    });
  });

  test("the version constant is the version of package.json", () => {
    const pkg = JSON.parse(readFileSync(`${process.cwd()}/package.json`, "utf8"));
    expect(SDK_VERSION).toBe(pkg.version);
  });

  test("the same error object is sent one time", async () => {
    const { client, sent } = makeClient();
    const error = thrown("twice");
    expect(client.captureException(error)).toBeDefined();
    expect(client.captureException(error)).toBeUndefined();
    expect(await sentEvents(client, sent)).toHaveLength(1);
  });

  test("equal handled errors are all sent", async () => {
    const { client, sent } = makeClient();
    for (let n = 0; n < 10; n++) client.captureException(thrown("same"));
    expect(await sentEvents(client, sent)).toHaveLength(10);
  });

  test("an unhandled error that repeats inside one second counts as one", async () => {
    const { client, sent } = makeClient();
    const raise = () => thrown("loop");
    for (let n = 0; n < 5; n++)
      client.captureException(raise(), { mechanism: { type: "onerror", handled: false } });
    expect(await sentEvents(client, sent)).toHaveLength(1);
  });

  test("maxEventsPerPage stops a loop for the rest of the hour, with one line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({ maxEventsPerPage: 3 });
    const clock = vi.spyOn(performance, "now");
    const start = performance.now();
    const loop = () => {
      for (let n = 0; n < 10; n++) client.captureException(thrown(`n${n}`));
    };
    clock.mockReturnValue(start);
    loop();
    clock.mockReturnValue(start + 59 * 60_000);
    loop();
    clock.mockRestore();
    expect(await sentEvents(client, sent)).toHaveLength(3);
    expect(error.mock.calls).toEqual([
      [
        "[mothtrap] The page sent 3 events in one hour (maxEventsPerPage). The SDK drops the events until the hour ends.",
      ],
    ]);
    vi.spyOn(performance, "now").mockReturnValue(start + 61 * 60_000);
    loop();
    vi.mocked(performance.now).mockRestore();
    expect(await sentEvents(client, sent)).toHaveLength(6);
    expect(error).toHaveBeenCalledTimes(1);
  });

  test("maxEventsPerPage 0 sends nothing, also after an hour", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({ maxEventsPerPage: 0 });
    vi.spyOn(performance, "now").mockReturnValue(2 * 60 * 60_000);
    client.captureException(thrown("x"));
    vi.mocked(performance.now).mockRestore();
    expect(await sentEvents(client, sent)).toHaveLength(0);
  });

  test("ignoreErrors, allowUrls and denyUrls drop errors", async () => {
    const { client, sent } = makeClient({ ignoreErrors: ["ResizeObserver", /^TypeError: x/] });
    client.captureException(new Error("ResizeObserver loop limit exceeded"));
    client.captureException(new TypeError("x is undefined"));
    client.captureException(new Error("kept"));
    expect((await sentEvents(client, sent)).map((e) => e.exceptions?.[0].message)).toEqual([
      "kept",
    ]);

    const denied = makeClient({ denyUrls: [/extension:\/\//] });
    const error = new Error("from extension");
    error.stack = "Error: from extension\n    at x (chrome-extension://abc/content.js:1:1)";
    denied.client.captureException(error);
    expect(await sentEvents(denied.client, denied.sent)).toHaveLength(0);

    const allowed = makeClient({ allowUrls: ["https://shop.example.com"] });
    allowed.client.captureException(error);
    expect(await sentEvents(allowed.client, allowed.sent)).toHaveLength(0);
  });

  test("a pattern with the flag g matches each error", async () => {
    const { client, sent } = makeClient({
      ignoreErrors: [/ResizeObserver/g],
      denyUrls: [/extension/g],
    });
    for (let n = 0; n < 4; n++) {
      client.captureException(new Error("ResizeObserver loop"));
      const error = new Error("x");
      error.stack = "Error: x\n    at x (chrome-extension://abc/content.js:1:1)";
      client.captureException(error);
    }
    expect(await sentEvents(client, sent)).toHaveLength(0);
  });

  test("a pattern with no value matches nothing", async () => {
    const { client, sent } = makeClient({ ignoreErrors: [undefined as unknown as string] });
    client.captureException(new Error("kept"));
    expect(await sentEvents(client, sent)).toHaveLength(1);
  });

  test("sampleRate drops a share of the events", async () => {
    const { client, sent } = makeClient({ sampleRate: 0.5 });
    const random = vi.spyOn(Math, "random");
    random.mockReturnValueOnce(0.7).mockReturnValueOnce(0.2);
    client.captureException(new Error("dropped"));
    client.captureException(new Error("kept"));
    random.mockRestore();
    expect((await sentEvents(client, sent)).map((e) => e.exceptions?.[0].message)).toEqual([
      "kept",
    ]);
  });

  test("beforeSend can change or drop an event", async () => {
    const { client, sent } = makeClient({
      beforeSend: (event, hint) => {
        if ((hint.originalException as Error).message === "drop") return null;
        event.tags = { changed: "yes" };
        return event;
      },
    });
    client.captureException(new Error("drop"));
    client.captureException(new Error("keep"));
    const events = await sentEvents(client, sent);
    expect(events).toHaveLength(1);
    expect(events[0].tags).toEqual({ changed: "yes" });
  });

  test("an SDK fault never reaches the app", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = makeClient({
      beforeSend: () => {
        throw new Error("bug in beforeSend");
      },
    });
    expect(() => client.captureException(new Error("x"))).not.toThrow();
    expect(client.captureException(new Error("y"))).toBeUndefined();
    expect(error.mock.calls).toEqual([
      ["[mothtrap] beforeSend threw Error: bug in beforeSend, so the event is lost."],
    ]);
    error.mockRestore();
  });

  // The hook can be the code that removes personal data.
  test("an async beforeSend loses the event, with one line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({
      beforeSend: (async () => {
        throw new Error("rejected");
      }) as never,
    });
    expect(client.captureException(new Error("one"))).toBeUndefined();
    expect(client.captureMessage("two")).toBeUndefined();
    expect(await sentEvents(client, sent)).toEqual([]);
    expect(error.mock.calls).toEqual([
      ["[mothtrap] beforeSend returned a promise, so the event is lost. Return the event or null."],
    ]);
  });

  test.each([true, "text", {}, []])(
    "a beforeSend that returns %j loses the event, with one line",
    async (value) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const { client, sent } = makeClient({ beforeSend: () => value as never });
      client.captureException(new Error("one"));
      client.captureMessage("two");
      expect(await sentEvents(client, sent)).toEqual([]);
      expect(error.mock.calls).toEqual([
        [
          "[mothtrap] beforeSend returned no event, so the event is lost. Return the event or null.",
        ],
      ]);
    },
  );

  test.each([null, undefined])("a hook that returns %s writes no line", async (nothing) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({
      beforeSend: () => nothing,
      beforeBreadcrumb: () => nothing,
    });
    client.addBreadcrumb({ message: "crumb" });
    client.captureException(new Error("one"));
    expect(await sentEvents(client, sent)).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  test.each([
    ["a promise", async (crumb: object) => crumb, "returned a promise"],
    ["a text", () => "text", "returned no breadcrumb"],
    ["a list", () => [], "returned no breadcrumb"],
  ])("a beforeBreadcrumb that returns %s loses the breadcrumb", async (_, hook, line) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({ beforeBreadcrumb: hook as never });
    client.addBreadcrumb({ message: "one" });
    client.addBreadcrumb({ message: "two" });
    client.captureException(new Error("sent"));
    const [event] = await sentEvents(client, sent);
    expect(event!.exceptions?.[0]?.message).toBe("sent");
    expect(event!.breadcrumbs ?? []).toEqual([]);
    expect(error.mock.calls).toEqual([[expect.stringContaining(`beforeBreadcrumb ${line}`)]]);
  });
});

describe("a bad value never throws into the app", () => {
  const noText = Object.create(null) as string;

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  test("an error that throws a value with no text", () => {
    const { client } = makeClient({
      beforeSend: () => {
        throw noText;
      },
    });
    expect(client.captureException(new Error("x"))).toBeUndefined();
    expect(client.captureMessage("x")).toBeUndefined();
    const hostile = Object.defineProperty(new Error("x"), "message", {
      get: () => {
        throw noText;
      },
    });
    expect(client.captureException(hostile)).toBeUndefined();
    expect(makeClient().client.captureException(hostile)).toBeDefined();
  });

  test("the scope functions", async () => {
    const { client, sent } = makeClient();
    client.setTags(undefined as unknown as Record<string, string>);
    client.setTag("a", noText);
    client.setTag(noText, "a");
    client.setFingerprint("abc" as unknown as string[]);
    client.setFingerprint([noText]);
    client.setTransaction(noText);
    client.setUser({ id: noText });
    client.setExtra(noText, 1);
    client.setContext(noText, {});
    client.addBreadcrumb(null as unknown as object);
    client.captureMessage("still works", "info", { tags: { b: noText } });
    const [event] = await sentEvents(client, sent);
    expect(event!.tags).toEqual({ a: "[No text]", b: "[No text]" });
  });

  test("init with no options", () => {
    expect(Mothtrap.init(null as unknown as Mothtrap.Options)).toBeUndefined();
    expect(Mothtrap.init(undefined as unknown as Mothtrap.Options)).toBeUndefined();
    expect(Mothtrap.init({} as Mothtrap.Options)).toBeUndefined();
    const missing = { url: undefined, key: KEYS.browser } as unknown as Mothtrap.Options;
    expect(Mothtrap.init(missing)).toBeUndefined();
    const lines = vi.mocked(console.error).mock.calls;
    expect(lines).toHaveLength(4);
    for (const [line] of lines) {
      expect(line).toBe(
        "[mothtrap] The SDK sends nothing, because it has no URL or no key. Set the url and key options.",
      );
    }
  });

  test("a hook that captures or logs does not call itself again", async () => {
    const beforeSend = vi.fn((event) => {
      client.captureException(new Error("in the hook"));
      return event;
    });
    const beforeBreadcrumb = vi.fn((crumb) => {
      console.warn("in the hook");
      client.addBreadcrumb({ message: "in the hook" });
      return crumb;
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client, sent } = makeClient({
      beforeSend,
      beforeBreadcrumb,
      breadcrumbs: { fetch: false, xhr: false, navigation: false, clicks: false },
    });
    client.install();
    console.warn("one");
    client.captureException(new Error("two"));
    expect(beforeSend).toHaveBeenCalledTimes(1);
    expect(beforeBreadcrumb).toHaveBeenCalledTimes(1);
    const events = await sentEvents(client, sent);
    expect(events).toHaveLength(1);
    expect(events[0]!.breadcrumbs).toHaveLength(1);
    await client.close(0);
  });
});

describe("captureMessage", () => {
  test("a template gives formatted, template and params", async () => {
    const { client, sent } = makeClient();
    client.captureMessage("Order {order} failed", "warning", { params: { order: 42 } });
    const [event] = await sentEvents(client, sent);
    expect(event.level).toBe("warning");
    expect(event.message).toEqual({
      formatted: "Order 42 failed",
      template: "Order {order} failed",
      params: [42],
    });
    expect(event.exceptions).toBeUndefined();
  });

  test("each level is valid", async () => {
    const { client, sent } = makeClient();
    for (const level of ["debug", "info", "warning", "error", "critical", "fatal"] as const) {
      client.captureMessage(`a ${level}`, level);
    }
    expect((await sentEvents(client, sent)).map((e) => e.level)).toEqual([
      "debug",
      "info",
      "warning",
      "error",
      "critical",
      "fatal",
    ]);
  });

  test("the default level is info", async () => {
    const { client, sent } = makeClient();
    client.captureMessage("hello");
    expect((await sentEvents(client, sent))[0].message).toEqual({ formatted: "hello" });
  });
});

describe("scope and user", () => {
  test("the user of the app goes out complete", async () => {
    const { client, sent } = makeClient({ sendUserIp: false });
    client.setUser({ id: 42, email: "ana@example.com", name: "Ana", username: "ana" });
    client.captureMessage("x");
    expect((await sentEvents(client, sent))[0].user).toEqual({
      id: "42",
      email: "ana@example.com",
      name: "Ana",
      username: "ana",
    });
  });

  test("the server adds the address with no option", async () => {
    const { client, sent } = makeClient();
    client.setUser({ id: "u-1", email: "ana@example.com", name: "Ana", username: "ana" });
    client.captureMessage("x");
    expect((await sentEvents(client, sent))[0].user).toEqual({
      id: "u-1",
      email: "ana@example.com",
      name: "Ana",
      username: "ana",
      infer_ip: true,
    });
  });

  test("no user and sendUserIp: false give no user object", async () => {
    const { client, sent } = makeClient({ sendUserIp: false });
    client.captureMessage("x");
    expect((await sentEvents(client, sent))[0].user).toBeUndefined();
  });

  test("tags, contexts, extra, fingerprint and transaction", async () => {
    const { client, sent } = makeClient();
    client.setTag("tenant", "acme");
    client.setTags({ ["x".repeat(65)]: "dropped", long: "v".repeat(300) });
    client.setContext("order", { id: 7, password: "hunter2" });
    client.setExtra("cart", { items: 3 });
    client.setFingerprint(["checkout", "{{ default }}"]);
    client.setTransaction("Checkout/Show");
    client.captureException(new Error("x"), { tags: { step: "pay" }, extra: { more: 1 } });
    const [event] = await sentEvents(client, sent);
    expect(event.tags).toEqual({ tenant: "acme", long: `${"v".repeat(197)}...`, step: "pay" });
    expect(event.contexts?.order).toEqual({ id: 7, password: "[Filtered]" });
    expect(event.extra).toEqual({ cart: { items: 3 }, more: 1 });
    expect(event.fingerprint).toEqual(["checkout", "{{ default }}"]);
    expect(event.transaction).toBe("Checkout/Show");
  });

  test("breadcrumbs are oldest first, with a maximum", async () => {
    const { client, sent } = makeClient({ maxBreadcrumbs: 2 });
    client.addBreadcrumb({ message: "one" });
    client.addBreadcrumb({ message: "two", category: "c", data: { token: "t" } });
    client.addBreadcrumb({ message: "three" });
    client.captureMessage("x");
    const [event] = await sentEvents(client, sent);
    expect(event.breadcrumbs?.map((b) => b.message)).toEqual(["two", "three"]);
    expect(event.breadcrumbs?.[0].data).toEqual({ token: "[Filtered]" });
    expect(event.breadcrumbs?.[0].timestamp).toMatch(/Z$/);
  });

  test("a beforeBreadcrumb that throws loses the breadcrumb, with one line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({
      beforeBreadcrumb: () => {
        throw new Error("bug in the hook");
      },
    });
    for (let i = 0; i < 3; i++) client.addBreadcrumb({ message: "private" });
    client.captureMessage("x");
    expect((await sentEvents(client, sent))[0]!.breadcrumbs).toBeUndefined();
    expect(error.mock.calls).toEqual([
      ["[mothtrap] beforeBreadcrumb threw Error: bug in the hook, so the breadcrumb is lost."],
    ]);
  });

  test("beforeBreadcrumb can drop a breadcrumb", async () => {
    const { client, sent } = makeClient({
      beforeBreadcrumb: (b) => (b.message === "secret" ? null : b),
    });
    client.addBreadcrumb({ message: "secret" });
    client.addBreadcrumb({ message: "ok" });
    client.captureMessage("x");
    expect((await sentEvents(client, sent))[0].breadcrumbs?.map((b) => b.message)).toEqual(["ok"]);
  });

  test("a very large extra fits the event budget", async () => {
    const { client, sent } = makeClient();
    const deep: Record<string, unknown> = {};
    let node = deep;
    for (let n = 0; n < 20; n++) {
      node.next = {};
      node = node.next as Record<string, unknown>;
    }
    client.captureMessage("x", "info", {
      extra: {
        deep,
        text: "y".repeat(100_000),
        wide: Object.fromEntries(Array.from({ length: 1000 }, (_, n) => [n, n])),
      },
    });
    const [event] = await sentEvents(client, sent);
    expect((event.extra!.text as string).length).toBe(1024);
    expect(Object.keys(event.extra?.wide as object)).toHaveLength(100);
    expect(JSON.stringify(event).length).toBeLessThan(1024 * 1024);
  });
});

describe("the global API", () => {
  test("init installs the global handlers", async () => {
    const fake = (await import("./helpers")).fakeFetch();
    const client = Mothtrap.init({
      url: "https://errors.example.com",
      key: KEYS.browser,
      fetch: fake.fetch,
    });
    expect(Mothtrap.getClient()).toBe(client);
    const error = new Error("from onerror");
    window.dispatchEvent(new ErrorEvent("error", { error, message: error.message }));
    const reason = new Error("from a promise");
    const rejection = new Event("unhandledrejection") as PromiseRejectionEvent;
    Object.defineProperty(rejection, "reason", { value: reason });
    window.dispatchEvent(rejection);
    await Mothtrap.flush(1000);
    const events = fake.sent.flatMap((s) => s.batch.items.map((i) => i.data));
    expect(events.map((e) => e.exceptions?.[0].mechanism)).toEqual([
      { type: "onerror", handled: false },
      { type: "onunhandledrejection", handled: false },
    ]);
  });

  test("an error event with no error object gets a synthetic stack", async () => {
    const fake = (await import("./helpers")).fakeFetch();
    Mothtrap.init({ url: "https://errors.example.com", key: KEYS.browser, fetch: fake.fetch });
    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "Script error.",
        filename: "https://cdn.example/a.js",
        lineno: 3,
        colno: 9,
      }),
    );
    await Mothtrap.flush(1000);
    const event = fake.sent[0].batch.items[0].data;
    expect(event.exceptions?.[0].message).toBe("Script error.");
    expect(event.exceptions?.[0].frames?.[0]).toMatchObject({
      abs_path: "https://cdn.example/a.js",
      line: 3,
      column: 9,
    });
  });

  test("the functions do nothing before init", () => {
    expect(Mothtrap.captureException(new Error("x"))).toBeUndefined();
    expect(Mothtrap.captureMessage("x")).toBeUndefined();
    expect(() => {
      Mothtrap.addBreadcrumb({ message: "x" });
      Mothtrap.setUser({ id: 1 });
      Mothtrap.setTag("a", "b");
      Mothtrap.setTags({ a: "b" });
      Mothtrap.setContext("a", {});
      Mothtrap.setExtra("a", 1);
      Mothtrap.setFingerprint(["a"]);
      Mothtrap.setTransaction("a");
    }).not.toThrow();
  });

  test("enabled false gives no client", () => {
    expect(
      Mothtrap.init({ url: "https://errors.example.com", key: KEYS.browser, enabled: false }),
    ).toBeUndefined();
  });

  test.each([
    ["mts_", "mts_0123456789abcdef0123456789abcdef"],
    ["rbs_", "rbs_0123456789abcdef0123456789abcdef"],
  ])("a server key (%s) turns the SDK off: one error and no request (J3)", async (_, key) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({ key });
    expect(client.enabled).toBe(false);
    expect(client.captureException(thrown("one"))).toBeUndefined();
    expect(client.captureMessage("two")).toBeUndefined();
    client.transport.flushQueue(true);
    await client.flush(100);
    expect(sent).toHaveLength(0);
    const logged = error.mock.calls.filter((call) => String(call[0]).startsWith("[mothtrap]"));
    expect(logged).toHaveLength(1);
    expect(String(logged[0][0])).toContain("server key");
  });

  test.each(["mtp_fedcba9876543210fedcba9876543210", "rbp_fedcba9876543210fedcba9876543210"])(
    "the browser key %s turns the SDK on",
    (key) => {
      const { client } = makeClient({ key });
      expect(client.enabled).toBe(true);
    },
  );

  test("init with a server key installs no handler and sends nothing (J3)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const calls: unknown[] = [];
    const fetch = (async (...args: unknown[]) => {
      calls.push(args);
      return new Response("{}", { status: 202 });
    }) as typeof globalThis.fetch;
    const original = console.warn;
    const client = Mothtrap.init({ url: "https://errors.example.com", key: KEYS.server, fetch });
    expect(client?.enabled).toBe(false);
    expect(console.warn).toBe(original);
    Mothtrap.captureException(new Error("x"));
    await Mothtrap.flush(100);
    expect(calls).toHaveLength(0);
  });
});

describe("a value that is not an Error (J9)", () => {
  test("a large rejection reason is cut before the SDK encodes it", async () => {
    const { client, sent } = makeClient();
    const reads = { count: 0 };
    const reason: Record<string, unknown> = {};
    for (let n = 0; n < 10_000; n++) {
      Object.defineProperty(reason, `k${n}`, {
        enumerable: true,
        get: () => {
          reads.count++;
          return "x".repeat(100);
        },
      });
    }
    client.captureException(reason, {
      mechanism: { type: "onunhandledrejection", handled: false },
    });
    expect(reads.count).toBeLessThanOrEqual(100);
    const [event] = await sentEvents(client, sent);
    expect(event.exceptions?.[0]?.message?.startsWith("Non-Error value: {")).toBe(true);
  });

  test("the message of a rejection reason filters sensitive keys", async () => {
    const { client, sent } = makeClient();
    client.captureException({ code: 401, token: "SECRET" });
    const [event] = await sentEvents(client, sent);
    expect(event.exceptions?.[0]?.message).toBe(
      'Non-Error value: {"code":401,"token":"[Filtered]"}',
    );
  });
});

describe("the request of an event (J8)", () => {
  test("the Referer has no query string and no fragment", async () => {
    Object.defineProperty(document, "referrer", {
      value: "https://app.example/reset?token=RT#frag",
      configurable: true,
    });
    try {
      const { client, sent } = makeClient();
      client.captureException(thrown("x"));
      const [event] = await sentEvents(client, sent);
      expect(event.request?.headers?.Referer).toBe("https://app.example/reset");
    } finally {
      Object.defineProperty(document, "referrer", { value: "", configurable: true });
    }
  });
});

test("a sensitive key in a parameter of a message is filtered in the text also", async () => {
  const { client, sent } = makeClient();
  client.captureMessage("login {user}", "info", { params: { user: { password: "hunter2" } } });
  client.captureMessage("{password} {user.api_key} {order}", "info", {
    params: { password: "hunter2", "user.api_key": "hunter2", order: 42 },
  });
  const [event, named] = await sentEvents(client, sent);
  expect(event!.message!.formatted).toBe('login {"password":"[Filtered]"}');
  expect(named!.message).toEqual({
    formatted: "[Filtered] [Filtered] 42",
    template: "{password} {user.api_key} {order}",
    params: ["[Filtered]", "[Filtered]", 42],
  });
  const raw = makeClient({ scrub: false });
  raw.client.captureMessage("{token}", "info", { params: { token: "visible" } });
  const [plain] = await sentEvents(raw.client, raw.sent);
  expect(plain!.message!.formatted).toBe("visible");
});

test("a hook that throws a new text each time gives one line", () => {
  const lines = vi.spyOn(console, "error").mockImplementation(() => {});
  let count = 0;
  const { client } = makeClient({
    beforeSend: () => {
      throw new Error(`fault ${count++}`);
    },
    beforeBreadcrumb: () => {
      throw new Error(`fault ${count++}`);
    },
  });
  for (let n = 0; n < 50; n++) {
    client.addBreadcrumb({ message: "x" });
    client.captureException(new Error("x"));
  }
  expect(lines.mock.calls).toEqual([
    ["[mothtrap] beforeBreadcrumb threw Error: fault 0, so the breadcrumb is lost."],
    ["[mothtrap] beforeSend threw Error: fault 1, so the event is lost."],
  ]);
});
