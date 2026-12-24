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

describe("the source lines", () => {
  /** An error with 30 frames of this file. */
  const deep = (left: number, cause?: Error): Error =>
    left ? deep(left - 1, cause) : new Error("deep", { cause });
  const counts = async (sent: ReturnType<typeof start>["sent"]) => {
    Mothtrap.captureException(deep(60, deep(60)));
    await Mothtrap.flush(1000);
    return sent[0]!.batch.items[0]!.data.exceptions!.map(({ frames = [] }) => [
      frames.length,
      frames.filter((frame) => frame.context).length,
      frames.slice(0, 10).every((frame) => frame.context),
    ]);
  };
  test("only the 10 newest frames have them when the SDK raised the limit", async () => {
    Error.stackTraceLimit = 10;
    expect(await counts(start().sent)).toEqual([
      [20, 10, true],
      [20, 10, true],
    ]);
  });
  test("an app that sets a higher limit has them for its frames", async () => {
    Error.stackTraceLimit = 24;
    expect(await counts(start().sent)).toEqual([
      [24, 24, true],
      [24, 24, true],
    ]);
    await Mothtrap.close(0);
    Error.stackTraceLimit = 10;
    expect((await counts(start({ stackTraceLimit: 20 }).sent))[0]).toEqual([20, 20, true]);
  });
});

test("close does not fail when the app froze Error", async () => {
  // The other tests change this field.
  const define = (value: PropertyDescriptor) =>
    Object.defineProperty(Error, "stackTraceLimit", value);
  Error.stackTraceLimit = 10;
  start();
  define({ value: 20, writable: false, enumerable: true, configurable: true });
  await expect(Mothtrap.close(0)).resolves.toBe(true);
  define({ value: limit, writable: true, enumerable: true, configurable: true });
});

test("an empty url or key keeps the SDK off, also with the variables of the environment", () => {
  vi.stubEnv("MOTHTRAP_URL", "https://errors.example.com");
  vi.stubEnv("MOTHTRAP_KEY", KEYS.server);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const works = (options: NodeOptions) => {
    Mothtrap.init({ fetch: fakeFetch().fetch, globalHandlers: false, ...options });
    return Mothtrap.captureMessage("x") !== undefined;
  };
  expect(works({})).toBe(true);
  expect(works({ url: null, key: undefined } as never)).toBe(true);
  expect(works({ url: "" })).toBe(false);
  expect(works({ key: "" })).toBe(false);
});

test("a transport of Node keeps no function that holds the event", () => {
  const { client } = makeClient();
  client.captureMessage("x");
  const { queue } = client.transport as unknown as { queue: object[] };
  expect(Object.keys(queue[0]!).sort()).toEqual(["id", "json", "size", "type"]);
});

test("a request that captures in the body of a text keeps no secret", async () => {
  const { client, sent } = makeClient({ requestBody: "always" });
  const request = (body: string) => ({
    ...{ method: "POST", url: "/", headers: { "content-type": "text/plain" }, body },
  });
  client.captureRequest(request("the author has mts_0123456789abcdef0123456789abcdef"), () =>
    client.captureMessage("a"),
  );
  const [event] = await sentEvents(client, sent);
  expect(event?.request?.body).toBe("the author has [Filtered]");
});

describe("an option with a wrong type never turns the SDK off", () => {
  const values: [string, unknown][] = [
    ["a text", "text"],
    ["an empty text", ""],
    ["a number", 100_000],
    ["null", null],
    ["an object", { a: 1 }],
    ["an array", ["text", 5]],
    ["true", true],
  ];
  const names = [
    ...["environment", "release", "dist", "sampleRate", "beforeSend", "beforeBreadcrumb"],
    ...["ignoreErrors", "ignoreTransactions", "minLevel", "debug", "tags", "sendErrorProperties"],
    ...["stackTraceLimit", "maxBreadcrumbs", "sendUserIp", "sendUserEmail", "sendUserName"],
    ...["enabled", "timeout", "outagePause", "maxQueueSize", "maxQueueBytes", "scrub"],
    ...["scrubAllow", "sdk", "globalHandlers", "exitMode", "shutdownTimeout", "projectRoot"],
    ...["serverName", "inAppInclude", "inAppExclude", "contextLines", "requestBody"],
    ...["requestHeaders", "compress", "breadcrumbs", "breadcrumbs.console", "breadcrumbs.http"],
  ];
  const quiet = () => {
    for (const name of ["log", "warn", "error"] as const)
      vi.spyOn(console, name).mockImplementation(() => {});
  };
  test.each(values.flatMap(([what, value]) => names.map((name) => [what, name, value] as const)))(
    "%s as %s",
    async (_, name, value) => {
      quiet();
      const [first, second] = name.split(".") as [string, string?];
      const { client, sent } = start({ [first]: second ? { [second]: value } : value });
      expect(client).toBeDefined();
      const request = {
        ...{ method: "POST", url: "/a?b=1", body: { mine: 1 } },
        headers: { "content-type": "application/json", host: "a.test" },
      };
      client!.captureRequest(request, () => {
        console.warn("a", { b: 1 });
        Mothtrap.captureMessage("one");
        Mothtrap.captureException(new Error("two"));
      });
      // fakeFetch also makes sure that the events match the schema of the protocol.
      const events = await sentEvents(client!, sent);
      expect(events).toHaveLength(2);
      // A wrong policy never sends the body.
      if (name === "requestBody") expect(events[0]?.request?.body).toBeUndefined();
    },
  );
  test.each(values)("%s as fetch", (_, value) => {
    quiet();
    const { client } = start({ fetch: value as never });
    expect(client?.enabled).toBe(true);
    expect(Mothtrap.captureMessage("one")).toBeDefined();
  });
  test("the url can be an object URL", async () => {
    const { client, sent } = start({ url: new URL("https://errors.example.com") as never });
    Mothtrap.captureMessage("one");
    await client!.flush(1000);
    expect(sent[0]?.url).toBe("https://errors.example.com/api/ingest/v1/batch");
  });
});

test.each(["yes", "ON", "true", "1"])("MOTHTRAP_ENABLED=no and MOTHTRAP_DEBUG=%s", (value) => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubEnv("MOTHTRAP_ENABLED", "no");
  vi.stubEnv("MOTHTRAP_DEBUG", value);
  start();
  expect(log).toHaveBeenCalledTimes(1);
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

describe("a name at a depth of the user", () => {
  const send = async (user: object, options: NodeOptions = {}) => {
    const { client, sent } = makeClient(options);
    client.setUser({ id: 1, ...user });
    client.captureMessage("x");
    return (await sentEvents(client, sent))[0]?.user;
  };
  const words = ["team", "plan", "company", "organization", "organisation", "tenant", "role"];
  const plurals = ["companies", "teams", "stores"];
  test.each([
    ...[...words, "group", "project", "store", "shop", ...plurals],
    ...["current_team", "currentTeam", "billing-plan"],
  ])("%s.name stays, also in a list", async (parent) => {
    for (const value of [{ name: "ACME" }, [{ name: "ACME" }, [{ name: "B" }]]])
      expect(await send({ [parent]: value })).toEqual({ id: 1, data: { [parent]: value } });
  });
  test.each([...["profile", "emergency_contact", "team_owner", "steam", "planner", "owners"]])(
    "%s.name needs sendUserName, also in a list",
    async (parent) => {
      const list = [{ name: "Ana", age: 3 }];
      for (const value of [list[0], list]) {
        expect(JSON.stringify(await send({ [parent]: value }))).not.toContain("Ana");
        expect(await send({ [parent]: value }, { sendUserName: true })).toEqual({
          id: 1,
          data: { [parent]: value },
        });
      }
    },
  );
  test.each([
    ...[
      "contact_name",
      "customerName",
      "emergency-contact-name",
      "team_lead_name",
      "ownerNames",
      "account_holder_name",
      "cardholderName",
    ],
  ])("%s needs sendUserName", async (key) => {
    expect(await send({ [key]: "Ana" })).toEqual({ id: 1 });
    expect(await send({ [key]: "Ana" }, { sendUserName: true })).toEqual({
      ...{ id: 1, data: { [key]: "Ana" } },
    });
  });
  test.each(["primaryEmailValue", "email_1_text", "backup_email_raw"])(
    "%s needs sendUserEmail",
    async (key) => {
      expect(await send({ [key]: "a@b.c" })).toEqual({ id: 1 });
      expect((await send({ [key]: "a@b.c" }, { sendUserEmail: true }))?.data).toEqual({
        [key]: "a@b.c",
      });
    },
  );
  test("the name of a group and a fact about an email address stay", async () => {
    const names = { company_name: "ACME", planName: "pro", billing_team_name: "Core" };
    const facts = { email_verified: true, emailVerifiedAt: "x", email_count: 1, voicemail: true };
    const things = { product_name: "a", fileName: "b", country_name: "c", domain_name: "d" };
    const other = { workspace_name: "e", email_provider: "f", emailTemplate: "g" };
    const data = { ...names, ...facts, ...things, ...other, rename: true, namespace: "a" };
    expect(await send(data)).toEqual({ id: 1, data });
  });
  test("a long name of a field costs linear time", () => {
    // With beforeSend, the queue stays empty, so the SDK reads each event.
    let read = 0;
    const { client } = start({ beforeSend: () => (read++, null) });
    const time = (key: string): number => {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 5; i++) {
        client?.setUser({ id: 1, [`${key}!`]: "a", data: { b: 1 }, more: { [key]: "a" } });
        const from = performance.now();
        client?.captureMessage("x");
        best = Math.min(best, performance.now() - from);
      }
      return best;
    };
    const people = ["e_mail_address", "mail_", "mailaddr", "name_", "user_name_", "first_name"];
    const others = ["ip_addr", "remote_addr", "nombre_", "apellido_", "correo_", "customer_"];
    const parts = [...people, ...others, "1", "_", "aB", "phone_", "dob_"];
    const slow: unknown[] = [];
    for (const part of parts) {
      const key = (size: number) => part.repeat(Math.ceil(size / part.length));
      const [small, large] = [time(key(16_000)), time(key(128_000))];
      // Linear is 8 times and quadratic is 64 times. The 10 ms are for the noise of a slow computer.
      if (large > 24 * small + 10) slow.push([part, small, large]);
    }
    expect(slow).toEqual([]);
    expect(read).toBe(parts.length * 10);
  }, 60_000);
  test("the line of debug has no line break and no more than 100 characters of the name", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { client } = start({ debug: true });
    client?.setUser({ id: 1, more: { [`first_name\n[mothtrap] ${"x".repeat(200)}\nemail`]: "a" } });
    client?.captureMessage("x");
    expect(log.mock.calls[0]).toEqual([
      `[mothtrap] debug: the SDK removed first_name [mothtrap] ${"x".repeat(78)} of the user. To send it, set sendUserName.`,
    ]);
  });
  test("only the direct parent counts, and only the key name stays", async () => {
    const owner = { name: "Ana", email: "a@b.c", ip: "1.2.3.4", size: 2 };
    const team = { owner, name: "Core", first_name: "Ana", email: "a@b.c", phone: "555" };
    expect(await send({ team, x: { name: "Ana", y: 1 } })).toEqual({
      id: 1,
      data: { team: { owner: { size: 2 }, name: "Core", phone: "[Filtered]" }, x: { y: 1 } },
    });
  });
});
