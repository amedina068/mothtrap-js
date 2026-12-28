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
  const error = Object.assign(new Error("x"), { code: "sk-0123456789abcdef0123456789abcdef" });
  const event = async (options: NodeOptions) => {
    const { client, sent } = makeClient(options);
    client.captureException(error, { extra });
    return (await sentEvents(client, sent))[0]!;
  };
  const on = await event({ scrubAllow: ["session", "maxTokens"] });
  expect(on.extra).toEqual({
    max_tokens: 5,
    session: "Bearer [Filtered]",
    author: "Ana [Filtered]",
  });
  expect(on.contexts?.exception).toEqual({ code: "[Filtered]" });
  Reflect.deleteProperty(error, "x");
  const { client, sent } = makeClient({ scrub: false });
  client.captureException(
    Object.assign(new Error("y"), { code: "sk-0123456789abcdef0123456789abcdef" }),
    {
      extra,
    },
  );
  const off = (await sentEvents(client, sent))[0]!;
  expect(off.extra).toEqual(extra);
  expect(off.contexts?.exception).toEqual({ code: "sk-0123456789abcdef0123456789abcdef" });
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

describe("the user that the app gives", () => {
  const send = async (user: object, options: NodeOptions = {}) => {
    const { client, sent } = makeClient(options);
    client.setUser({ id: 1, ...user });
    client.captureMessage("x");
    return (await sentEvents(client, sent))[0]?.user;
  };
  const card = "4111 1111 1111 1111";

  test("goes out complete at each depth, with no option", async () => {
    const known = { email: "a@b.c", username: "ana", name: "Ana", ip_address: "1.2.3.4" };
    const own = {
      ...{ first_name: "Ana", customerName: "B", backup_email_raw: "x@b.c", plan: "pro" },
      ...{ phone: "+52 55 1234 5678", address: { street: "Main 1" }, last_login_ip: "1.2.3.4" },
      profile: { name: "Ana", contacts: [{ email: "c@b.c", dob: "1990-01-01" }] },
    };
    expect(await send({ ...known, ...own })).toEqual({ id: "1", ...known, data: own });
    expect(await send({ data: own })).toEqual({ id: "1", data: own });
  });
  test("a credential is filtered by its key and by its value", async () => {
    const secrets = { password: "x", api_key: "x", card_number: card, credentials: { a: 1 } };
    const texts = {
      note: `card ${card}`,
      // An id and a time can have the form of a card number, as a number.
      order: 4111111111111111,
      link: "https://ana:hunter2@h.test/",
      header: "Bearer abc.def-123456",
      text: "password=hunter2",
    };
    const hidden = Object.fromEntries(Object.keys(secrets).map((key) => [key, "[Filtered]"]));
    const clean = {
      note: "card [Filtered]",
      order: 4111111111111111,
      link: "https://ana:[Filtered]@h.test/",
      header: "Bearer [Filtered]",
      text: "password=[Filtered]",
    };
    const all = { ...secrets, ...texts };
    const out = { ...hidden, ...clean };
    expect(await send({ ...all, more: [{ in: all }], data: { mine: all } })).toEqual({
      ...{ id: "1", data: { ...out, more: [{ in: out }], mine: out } },
    });
    expect(await send({ username: "sk-0123456789abcdef0123456789abcdef", name: "Ana" })).toEqual({
      ...{ id: "1", username: "[Filtered]", name: "Ana" },
    });
  });
  test("the digits of a phone number or of an id are not a card number", async () => {
    // These digits pass the check of a card number.
    const digits = "5215512345678";
    const { client, sent } = makeClient();
    client.setUser({ id: digits, username: digits, phone: digits, home: { cellPhone: +digits } });
    client.captureMessage("x");
    expect((await sentEvents(client, sent))[0]?.user).toEqual({
      ...{ id: digits, username: digits },
      data: { phone: digits, home: { cellPhone: +digits } },
    });
    expect((await send({ note: card }))?.data).toEqual({ note: "[Filtered]" });
    const phones = ["phone", "phoneNumber", "mobile_phone", "homephone", "cell", "tel2", "phones"];
    for (const key of [...phones, "whatsapp", "telefono", "celular", "phone_home", "móvil"])
      expect((await send({ [key]: [`+${digits}`] }))?.data, key).toEqual({ [key]: [`+${digits}`] });
  });
  test("a name with phone or mobile keeps the other rules", async () => {
    const token = "sk_live_0123456789abcdef0123";
    const texts = {
      url: "https://x.test/login?token=hunter2",
      key: token,
      header: "Bearer hunter2.hunter2.hunter2",
      json: '{"password":"hunter2","pin":4321}',
      card: `card ${card}`,
      number: card,
    };
    const names = ["mobile_login_link", "phone_webhook", "mobile_app_key2", "mobile_devices"];
    for (const name of [...names, "microphone_config", "iphone", "mobile_payment", "phone"]) {
      const values = Object.entries(texts).map(([key, text]) => [`${key}_${name}`, text]);
      const own = {
        [name]: texts,
        ...Object.fromEntries(values),
        [`${name}s`]: Object.values(texts),
      };
      for (const user of [own, { data: own }]) {
        const sent = JSON.stringify(await send(user));
        expect(sent, name).not.toMatch(/hunter2|sk_live|4321|4111/);
      }
    }
    // These 15 digits are a card, and the names are not the name of a phone number.
    const amex = "378282246310005";
    for (const key of ["mobile_payment", "iphone", "microphone", "mobile_app", "note"])
      expect((await send({ [key]: amex }))?.data, key).toEqual({ [key]: "[Filtered]" });
  });
  test("a card number stays only in id and username", async () => {
    expect(
      await send({ id: card, username: card, name: card, email: card, ip_address: card }),
    ).toEqual({
      ...{ id: card, username: card, name: "[Filtered]", email: "[Filtered]" },
      ip_address: "[Filtered]",
    });
  });
  test("the user info of a URL is filtered in each field, and an email address stays", async () => {
    const link = "admin:hunter2@proxy:8080";
    const sent = await send({
      id: link,
      username: link,
      name: link,
      email: link,
      ip_address: link,
      site: link,
    });
    expect(JSON.stringify(sent)).not.toContain("hunter2");
    const mail = "ana@example.com";
    expect(await send({ username: mail, email: mail, note: `Write to ${mail}` })).toEqual({
      ...{ id: "1", username: mail, email: mail, data: { note: `Write to ${mail}` } },
    });
  });
  test("an email address in a message or in extra obeys the rules as before", async () => {
    const { client, sent } = makeClient();
    client.setUser({ id: 1, email: "a@b.c" });
    client.setExtra("login", { password: "x", token: "y" });
    client.captureMessage(`paid with ${card}`);
    const [event] = await sentEvents(client, sent);
    expect(event?.message?.formatted).toBe("paid with [Filtered]");
    expect(event?.extra).toEqual({ login: { password: "[Filtered]", token: "[Filtered]" } });
  });
  test("a long name of a field costs linear time", () => {
    // With beforeSend, the queue stays empty, so the SDK reads each event.
    let read = 0;
    const { client } = start({ beforeSend: () => (read++, null) });
    const time = (key: string): number => {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 5; i++) {
        client?.setUser({
          ...{ id: 1, username: key, [`${key}!`]: key, data: { b: key } },
          more: { [key]: "a" },
        });
        const from = performance.now();
        client?.captureMessage("x");
        best = Math.min(best, performance.now() - from);
      }
      return best;
    };
    const parts = ["phone_", "mobile", "tel", "cell_", "1", "_", "aB", "\\", '"', "password="];
    const slow: unknown[] = [];
    for (const part of parts) {
      const key = (size: number) => part.repeat(Math.ceil(size / part.length));
      const [small, large] = [time(key(16_000)), time(key(128_000))];
      // Linear is 8 times and quadratic is 64 times. The 20 ms are for the noise of a slow computer.
      if (large > 48 * small + 20) slow.push([part, small, large]);
    }
    expect(slow).toEqual([]);
    expect(read).toBe(parts.length * 10);
  }, 60_000);
});
