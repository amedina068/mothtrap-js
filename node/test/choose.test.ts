// The options that only Node has. browser/test/choose.test.ts has the other ones.
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Mothtrap from "../src/index";
import type { NodeOptions } from "../src/types";
import { fakeFetch, KEYS, makeClient, sentEvents } from "./helpers";

const limit = Error.stackTraceLimit;
afterEach(async () => {
  await Mothtrap.close(0);
  vi.unstubAllEnvs();
  Error.stackTraceLimit = limit;
});
const start = (options: NodeOptions = {}) => {
  const { fetch: send, sent } = fakeFetch();
  const client = Mothtrap.init({
    ...{ url: "https://errors.example.com", key: KEYS.server, fetch: send, globalHandlers: false },
    ...options,
  });
  return { client, sent };
};

describe("MOTHTRAP_ENABLED and MOTHTRAP_DEBUG", () => {
  test.each(["false", "0", "off", "no", " FALSE "])("%s turns the SDK off", (value) => {
    vi.stubEnv("MOTHTRAP_ENABLED", value);
    expect(start().client).toBeUndefined();
    expect(Mothtrap.captureMessage("x")).toBeUndefined();
    // The option wins.
    expect(start({ enabled: true }).client).toBeDefined();
  });
  test.each(["", "true", "1", "yes", "maybe"])("%s keeps the SDK on", (value) => {
    vi.stubEnv("MOTHTRAP_ENABLED", value);
    expect(start().client).toBeDefined();
    expect(start({ enabled: false }).client).toBeUndefined();
  });
  test("MOTHTRAP_DEBUG=1 writes the lines, also for an SDK that is off", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("MOTHTRAP_DEBUG", "1");
    start({ sampleRate: 0 });
    Mothtrap.captureMessage("x");
    start({ enabled: false });
    start({ debug: false, sampleRate: 0 });
    Mothtrap.captureMessage("x");
    expect(log.mock.calls).toEqual([
      ["[mothtrap] debug: the SDK dropped the event. The cause is sampleRate."],
      [
        "[mothtrap] debug: the SDK is off, so it sends nothing. The cause is the enabled option or MOTHTRAP_ENABLED.",
      ],
    ]);
  });
});

test("stackTraceLimit becomes 20, only from a smaller number", async () => {
  for (const [value, option, expected] of [
    [10, undefined, 20],
    [10, 50, 50],
    [10, false, 10],
    [100, undefined, 100],
  ] as const) {
    Error.stackTraceLimit = value;
    start(option === undefined ? {} : { stackTraceLimit: option });
    expect(Error.stackTraceLimit).toBe(expected);
    await Mothtrap.close(0);
    expect(Error.stackTraceLimit).toBe(value);
  }
});

test("the value rules stay on for an allowed key, and scrub: false turns all off", async () => {
  const extra = { max_tokens: 5, session: "Bearer abc123def456", author: "Ana 4242424242424242" };
  const error = Object.assign(new Error("x"), { code: "sk-0123456789abcdef0123" });
  const event = async (options: NodeOptions) => {
    const { client, sent } = makeClient(options);
    client.captureException(error, { extra });
    return (await sentEvents(client, sent))[0]!;
  };
  const on = await event({ scrubAllow: ["session", "maxTokens"] });
  expect(on.extra).toEqual({ max_tokens: 5, session: "[Filtered]", author: "Ana [Filtered]" });
  expect(on.contexts?.exception).toEqual({ code: "[Filtered]" });
  Reflect.deleteProperty(error, "x");
  const { client, sent } = makeClient({ scrub: false });
  client.captureException(Object.assign(new Error("y"), { code: "sk-0123456789abcdef0123" }), {
    extra,
  });
  const off = (await sentEvents(client, sent))[0]!;
  expect(off.extra).toEqual(extra);
  expect(off.contexts?.exception).toEqual({ code: "sk-0123456789abcdef0123" });
});

test("ignoreTransactions uses the route of Express, for an automatic and a manual capture", async () => {
  const { client, sent } = makeClient({ ignoreTransactions: ["GET /health*"] });
  const route = { path: "/health/:part" };
  const layer = {
    route,
    matchers: [(path: string) => ({ path, params: { part: "db" } })],
    rawPath: "/health/:part",
  };
  const request = {
    ...{ method: "GET", originalUrl: "/health/db", headers: {}, route },
    app: { path: () => "", router: { stack: [layer] } },
  };
  client.captureRequest(request, () => client.captureMessage("drop"));
  client.captureMessage("keep");
  const all = await sentEvents(client, sent);
  expect(all.map((event) => event.message?.formatted)).toEqual(["keep"]);
});
