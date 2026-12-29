import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { scrubText } from "../src/frames";
import * as Mothtrap from "../src/index";
import type { NodeOptions } from "../src/types";
import { SDK_VERSION } from "../src/version";
import { KEYS, makeClient, sentEvents, thrown } from "./helpers";

afterEach(async () => {
  await Mothtrap.close(0);
  vi.unstubAllEnvs();
});

describe("captureException", () => {
  test("it sends one valid event with the Node frames and contexts", async () => {
    const { client, sent } = makeClient({ release: "shop@1.0.0", environment: "production" });
    const id = client.captureException(thrown("Card declined"));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const [event] = await sentEvents(client, sent);
    expect(sent[0]!.batch.items[0]).toMatchObject({ type: "event", id });
    expect(event).toMatchObject({
      level: "error",
      platform: "node",
      release: "shop@1.0.0",
      environment: "production",
      server_name: hostname(),
      exceptions: [
        { type: "Error", message: "Card declined", mechanism: { type: "generic", handled: true } },
      ],
      contexts: {
        runtime: { name: "node", version: process.versions.node },
        os: { name: expect.any(String), version: expect.any(String) },
        app: { start_time: expect.any(String), memory_bytes: expect.any(Number) },
      },
    });
    expect(event!.request).toBeUndefined();
    expect(sent[0]!.batch.sdk).toEqual({
      name: "mothtrap.javascript.node",
      version: SDK_VERSION,
      packages: [{ name: "npm:@mothtrap/node", version: SDK_VERSION }],
    });
  });

  test("the debug id of a file has the path of its frames", async () => {
    const registry = globalThis as { __mothtrapDebugIds?: Record<string, string> };
    const path = join(process.cwd(), "dist", "server.mjs");
    const debug_id = "85314830-023f-5cf1-a267-535f4e37bb17";
    const error = new Error("render");
    error.stack = `Error: render\n    at render (${pathToFileURL(path)}:9:120)`;
    try {
      registry.__mothtrapDebugIds = { [`Error\n    at ${pathToFileURL(path)}:1:40`]: debug_id };
      const { client, sent } = makeClient();
      client.captureException(error);
      const [event] = await sentEvents(client, sent);
      expect(event!.exceptions![0]!.frames![0]!.abs_path).toBe(path);
      expect(event!.debug_meta).toEqual({
        images: [{ type: "sourcemap", code_file: path, debug_id }],
      });
    } finally {
      delete registry.__mothtrapDebugIds;
    }
  });

  test("the version constant is the version of package.json", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
    expect(SDK_VERSION).toBe(pkg.version);
  });

  test("the throw frame has a relative file, an absolute path and its source lines", async () => {
    const { client, sent } = makeClient();
    client.captureException(thrown("with context"));
    const [event] = await sentEvents(client, sent);
    const frames = event!.exceptions![0]!.frames!;
    const top = frames[0]!;
    expect(top.function).toBe("thrown");
    expect(top.file).toBe(join("test", "helpers.ts"));
    expect(top.abs_path).toBe(join(process.cwd(), "test", "helpers.ts"));
    expect(top.line).toBeGreaterThan(0);
    expect(top.column).toBeGreaterThan(0);
    expect(top.context?.line).toContain("throw new Error(message)");
    expect(top.context?.pre?.length).toBeGreaterThan(0);
    expect(top.context?.post?.length).toBeGreaterThan(0);
    expect(top.context?.pre?.length).toBeLessThanOrEqual(5);
  });

  test("no frame has in_app when the app sets no in-app rule", async () => {
    const { client, sent } = makeClient();
    client.captureException(thrown("no rule"));
    const [event] = await sentEvents(client, sent);
    for (const frame of event!.exceptions![0]!.frames!) expect(frame.in_app).toBeUndefined();
  });

  test("a frame of node_modules or of Node gets no source lines", async () => {
    const { client, sent } = makeClient();
    const error = new Error("library");
    error.stack = [
      "Error: library",
      `    at lib (${join(process.cwd(), "node_modules/lib/index.js")}:1:1)`,
      "    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
    ].join("\n");
    client.captureException(error);
    const [event] = await sentEvents(client, sent);
    const [lib, internal] = event!.exceptions![0]!.frames!;
    expect(lib).toMatchObject({ file: join("node_modules", "lib", "index.js"), line: 1 });
    expect(lib!.context).toBeUndefined();
    expect(internal).toMatchObject({ abs_path: "node:internal/process/task_queues", line: 95 });
    expect(internal!.context).toBeUndefined();
  });

  test("inAppInclude and inAppExclude set in_app on the frames that match", async () => {
    const { client, sent } = makeClient({ inAppInclude: ["test"], inAppExclude: ["test/helpers"] });
    client.captureException(thrown("rule"));
    const [event] = await sentEvents(client, sent);
    const frames = event!.exceptions![0]!.frames!;
    expect(frames[0]).toMatchObject({ file: join("test", "helpers.ts"), in_app: false });
    expect(frames[0]!.context).toBeUndefined();
    expect(frames[1]).toMatchObject({ file: join("test", "client.test.ts"), in_app: true });
    expect(frames[1]!.context?.line).toContain('thrown("rule")');
  });

  test("a file URL of an ES module becomes a path", async () => {
    const { client, sent } = makeClient({ projectRoot: "/srv/app" });
    const error = new Error("esm");
    error.stack = "Error: esm\n    at main (file:///srv/app/src/main.mjs:3:9)";
    client.captureException(error);
    const [event] = await sentEvents(client, sent);
    expect(event!.exceptions![0]!.frames![0]).toEqual({
      function: "main",
      abs_path: "/srv/app/src/main.mjs",
      file: join("src", "main.mjs"),
      line: 3,
      column: 9,
    });
  });

  test("the source lines have no bearer token, Mothtrap key, JWT or URL password", () => {
    expect(scrubText('headers: { Authorization: "Bearer abc123def456" }')).toBe(
      'headers: { Authorization: "Bearer [Filtered]" }',
    );
    expect(scrubText(`const key = "${KEYS.server}";`)).toBe('const key = "[Filtered]";');
    expect(scrubText("postgres://app:hunter2@db/app")).toBe("postgres://app:[Filtered]@db/app");
    expect(scrubText("git clone https://TOKEN@github.com/a")).toBe(
      "git clone https://[Filtered]@github.com/a",
    );
    expect(scrubText("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig")).toBe("[Filtered]");
    expect(scrubText("const bearer = true;")).toBe("const bearer = true;");
  });

  test("contextLines: 0 sends no source lines", async () => {
    const { client, sent } = makeClient({ contextLines: 0 });
    client.captureException(thrown("no lines"));
    const [event] = await sentEvents(client, sent);
    expect(event!.exceptions![0]!.frames![0]!.context).toBeUndefined();
  });

  test("the same error object is sent one time", async () => {
    const { client, sent } = makeClient();
    const error = thrown("twice");
    expect(client.captureException(error)).toBeDefined();
    expect(client.captureException(error)).toBeUndefined();
    expect(await sentEvents(client, sent)).toHaveLength(1);
  });

  test("ignoreErrors, sampleRate and beforeSend drop events", async () => {
    const { client, sent } = makeClient({
      ignoreErrors: [/ignored/],
      beforeSend: (event) => (event.exceptions?.[0]?.message === "drop me" ? null : event),
    });
    expect(client.captureException(thrown("ignored error"))).toBeUndefined();
    expect(client.captureException(thrown("drop me"))).toBeUndefined();
    expect(client.captureException(thrown("kept"))).toBeDefined();
    expect(await sentEvents(client, sent)).toHaveLength(1);
    const sampled = makeClient({ sampleRate: 0 });
    expect(sampled.client.captureException(thrown("sampled"))).toBeUndefined();
  });
});

describe("the scope and the privacy defaults", () => {
  test("the user of the app goes out with no option, and null removes it", async () => {
    const { client, sent } = makeClient();
    const user = { email: "user@example.com", name: "A Name", ip_address: "10.0.0.1" };
    client.setUser({ id: 42, ...user });
    client.captureMessage("hello");
    client.setUser(null);
    client.captureMessage("no user");
    const [first, second] = await sentEvents(client, sent);
    expect(first!.user).toEqual({ id: "42", ...user });
    expect(second).not.toHaveProperty("user");
  });

  test("sendUserIp never asks the server for the address", async () => {
    const { client, sent } = makeClient({ sendUserIp: true });
    client.setUser({ id: 42 });
    client.captureMessage("hello");
    expect((await sentEvents(client, sent))[0]!.user).toEqual({ id: "42" });
  });

  test("tags, contexts, extra, breadcrumbs, the transaction and the fingerprint go into the event", async () => {
    const { client, sent } = makeClient();
    client.addBreadcrumb({ message: "first step", category: "app" });
    client.addBreadcrumb({ message: "second step", data: { password: "hunter2" } });
    client.setTag("contract", "yes");
    client.setContext("order", { id: 7 });
    client.setExtra("secret_token", "abc");
    client.setTransaction("POST /checkout");
    client.setFingerprint(["checkout"]);
    client.captureMessage("Order {order} failed", "error", { params: { order: 42 } });
    const [event] = await sentEvents(client, sent);
    expect(event).toMatchObject({
      message: { formatted: "Order 42 failed", template: "Order {order} failed", params: [42] },
      tags: { contract: "yes" },
      contexts: { order: { id: 7 } },
      extra: { secret_token: "[Filtered]" },
      transaction: "POST /checkout",
      fingerprint: ["checkout"],
    });
    expect(event!.breadcrumbs!.map((crumb) => crumb.message)).toEqual([
      "first step",
      "second step",
    ]);
    expect(event!.breadcrumbs![1]!.data).toEqual({ password: "[Filtered]" });
  });

  test("serverName sets or removes server_name", async () => {
    const named = makeClient({ serverName: "web-1" });
    named.client.captureMessage("named");
    expect((await sentEvents(named.client, named.sent))[0]!.server_name).toBe("web-1");
    const none = makeClient({ serverName: false });
    none.client.captureMessage("none");
    expect((await sentEvents(none.client, none.sent))[0]!.server_name).toBeUndefined();
  });

  test("debug logs each capture and each dropped event", async () => {
    const debug = vi.spyOn(console, "log").mockImplementation(() => {});
    const { client, sent } = makeClient({ debug: true, sampleRate: 1 });
    client.captureMessage("seen");
    client.captureException(thrown("x"), { level: "error" });
    await sentEvents(client, sent);
    const lines = debug.mock.calls.map((call) => String(call[0]));
    expect(lines.filter((line) => line.includes("captured the event"))).toHaveLength(2);
    expect(lines.some((line) => line.includes("the server answered 202"))).toBe(true);
    for (const line of lines) expect(line).not.toContain(KEYS.server);
  });
});

describe("debug names the cause of a drop", () => {
  const down = { status: 522 };
  const limited = { status: 429, headers: { "retry-after": "20" } };
  const cases: [string, NodeOptions, unknown[], number, RegExp][] = [
    ["a pause", { outagePause: 30_000 }, [down], 1, /outage pause\. It ends in (29|30) seconds\.$/],
    ["a rate limit", {}, [limited], 1, /rate limit of the server\. It ends in (19|20) seconds\.$/],
    [
      "a full queue",
      { maxQueueSize: 1 },
      [],
      0,
      /a full queue \(maxQueueSize or maxQueueBytes\)\.$/,
    ],
    ["a filter", { ignoreErrors: ["second"] }, [], 1, /The cause is ignoreErrors\.$/],
  ];
  test.each(cases)("%s", async (_name, options, replies, flushes, line) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const debug = vi.spyOn(console, "log").mockImplementation(() => {});
    const { client } = makeClient({ debug: true, ...options }, replies as never);
    client.captureMessage("first");
    if (flushes) await client.flush(5000);
    debug.mockClear();
    expect(client.captureMessage("second")).toBeUndefined();
    expect(debug).toHaveBeenCalledTimes(1);
    expect(String(debug.mock.calls[0]![0])).toMatch(line);
    await client.close(0);
  });

  test("a closed client", async () => {
    const debug = vi.spyOn(console, "log").mockImplementation(() => {});
    const { client } = makeClient({ debug: true });
    await client.close(0);
    client.captureException(new Error("x"));
    expect(String(debug.mock.calls[0]![0])).toContain("The cause is close().");
  });
});

describe("init and the environment", () => {
  test("init reads MOTHTRAP_URL, MOTHTRAP_KEY, MOTHTRAP_ENVIRONMENT and MOTHTRAP_RELEASE", () => {
    vi.stubEnv("MOTHTRAP_URL", "https://errors.example.com");
    vi.stubEnv("MOTHTRAP_KEY", KEYS.server);
    vi.stubEnv("MOTHTRAP_ENVIRONMENT", "staging");
    vi.stubEnv("MOTHTRAP_RELEASE", "shop@2.0.0");
    const client = Mothtrap.init({ globalHandlers: false });
    expect(client?.enabled).toBe(true);
    expect(client?.options).toMatchObject({ environment: "staging", release: "shop@2.0.0" });
    expect(client?.transport.endpoint).toBe("https://errors.example.com/api/ingest/v1/batch");
  });

  test("the old RUSTYBAR_* names work with one warning each", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("MOTHTRAP_URL", "");
    vi.stubEnv("MOTHTRAP_KEY", "");
    vi.stubEnv("RUSTYBAR_URL", "https://errors.example.com");
    vi.stubEnv("RUSTYBAR_KEY", KEYS.server);
    const client = Mothtrap.init({ globalHandlers: false });
    expect(client?.enabled).toBe(true);
    const lines = error.mock.calls.map((call) => String(call[0]));
    expect(lines).toEqual([
      expect.stringContaining("RUSTYBAR_URL. Rename it to MOTHTRAP_URL"),
      expect.stringContaining("RUSTYBAR_KEY. Rename it to MOTHTRAP_KEY"),
    ]);
    for (const line of lines) expect(line).not.toContain(KEYS.server);
  });

  test("the environment is NODE_ENV, else production", () => {
    vi.stubEnv("MOTHTRAP_ENVIRONMENT", "");
    vi.stubEnv("NODE_ENV", "development");
    expect(makeClient().client.options.environment).toBe("development");
    vi.stubEnv("NODE_ENV", "");
    expect(makeClient().client.options.environment).toBe("production");
  });

  test("with no URL or no key, the SDK logs one error and sends nothing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("MOTHTRAP_URL", "");
    vi.stubEnv("MOTHTRAP_KEY", "");
    const { client, sent } = makeClient({ url: "", key: "" });
    expect(client.captureMessage("lost")).toBeUndefined();
    expect(await sentEvents(client, sent)).toEqual([]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain("no URL or no key");
  });

  test("an http:// URL of a public host is refused", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({ url: "http://errors.example.com" });
    expect(client.captureMessage("lost")).toBeUndefined();
    expect(await sentEvents(client, sent)).toEqual([]);
    expect(String(error.mock.calls[0]![0])).toContain("must start with https://");
  });

  test("enabled: false makes no client", () => {
    expect(Mothtrap.init({ enabled: false })).toBeUndefined();
    expect(Mothtrap.captureMessage("nothing")).toBeUndefined();
  });

  test("the module functions use the client of init", async () => {
    const { fetch, sent } = (await import("./helpers")).fakeFetch();
    Mothtrap.init({
      url: "https://errors.example.com",
      key: KEYS.server,
      fetch,
      globalHandlers: false,
    });
    Mothtrap.setUser({ id: 1 });
    Mothtrap.setTags({ a: "1" });
    Mothtrap.addBreadcrumb({ message: "crumb" });
    expect(Mothtrap.captureException(thrown("module"))).toBeDefined();
    expect(await Mothtrap.flush(1000)).toBe(true);
    expect(sent[0]!.batch.items[0]!.data).toMatchObject({
      user: { id: "1" },
      tags: { a: "1" },
      breadcrumbs: [{ message: "crumb" }],
    });
    expect(await Mothtrap.close(1000)).toBe(true);
    expect(Mothtrap.getClient()).toBeUndefined();
  });
});
