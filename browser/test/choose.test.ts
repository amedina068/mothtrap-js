// The options with which the app chooses what to report, and what each event has.
import { afterEach, beforeEach, describe, expect, type Mock, test, vi } from "vitest";
import table from "../../core/test/keys.json";
import * as sdk from "../src/index";
import type { MothtrapEvent, Options, User } from "../src/types";
import { fakeFetch, KEYS, makeClient, sentEvents, thrown } from "./helpers";

let log: Mock;
let error: Mock;
beforeEach(() => {
  log = vi.spyOn(console, "log").mockImplementation(() => {}) as Mock;
  error = vi.spyOn(console, "error").mockImplementation(() => {}) as Mock;
});
const lines = (spy: Mock) => spy.mock.calls.map(([line]) => String(line));

/** The titles of the events that go out. */
async function titles(options: Partial<Options>, run: (client: sdk.Client) => void) {
  const { client, sent } = makeClient(options);
  run(client);
  return (await sentEvents(client, sent)).map(
    (event) => event.message?.formatted ?? event.exceptions?.[0]?.message,
  );
}

/** An error with this stack. */
function at(message: string, ...frames: string[]): Error {
  const value = new Error(message);
  value.stack = [`Error: ${message}`, ...frames.map((frame) => `    at ${frame}`)].join("\n");
  return value;
}

describe("minLevel", () => {
  const run = (client: sdk.Client) => {
    for (const level of ["debug", "info", "warning", "error", "critical", "fatal"] as const)
      client.captureMessage(level, level as never);
    client.captureException(new Error("an error"));
    client.captureException(new Error("a warning"), { level: "warning" });
  };
  test("drops the lower levels, for the messages and the errors", async () => {
    expect(await titles({ minLevel: "warning" }, run)).toEqual([
      ...["warning", "error", "critical", "fatal", "an error", "a warning"],
    ]);
    expect(await titles({ minLevel: "error" }, run)).toEqual([
      ...["error", "critical", "fatal", "an error"],
    ]);
  });
  test("has no default, and a bad value writes one line and drops nothing", async () => {
    expect(await titles({}, run)).toHaveLength(8);
    expect(lines(error)).toEqual([]);
    expect(await titles({ minLevel: "warn" as never }, run)).toHaveLength(8);
    expect(lines(error)).toEqual([
      "[mothtrap] The SDK ignores minLevel, because it is not a level.",
    ]);
  });
  test("an unknown level of the app goes out", async () => {
    expect(
      await titles({ minLevel: "fatal" }, (client) =>
        // The schema refuses this level, so only the return value tells it.
        expect(client.transport.accepts("event")).toBe(true),
      ),
    ).toEqual([]);
  });
});

describe("ignoreErrors", () => {
  test("also drops a message, by its text", async () => {
    const kept = await titles({ ignoreErrors: ["noise", /^Error: x\d/] }, (client) => {
      client.captureMessage("some noise here");
      client.captureMessage("the {what}", "info", { params: { what: "noise" } });
      client.captureMessage("signal");
      client.captureException(new Error("x1"));
      client.captureException(new Error("y"));
      client.captureException("a noise string");
    });
    expect(kept).toEqual(["signal", "y"]);
  });
});

describe("ignoreTransactions", () => {
  const run = (client: sdk.Client) => {
    for (const name of ["/health", "/health/db", "/admin/users/edit", "/ADMIN/x", "a\nb"]) {
      client.setTransaction(name);
      client.captureMessage(name);
    }
    client.setTransaction(null);
    client.captureMessage("no transaction");
  };
  const all = ["/health", "/health/db", "/admin/users/edit", "/ADMIN/x", "a\nb", "no transaction"];
  test.each([
    ["/health", ["/health"]],
    ["/health*", ["/health", "/health/db"]],
    ["/admin/*/edit", ["/admin/users/edit"]],
    ["*/db", ["/health/db"]],
    ["*users*", ["/admin/users/edit"]],
    ["/hea", []],
    ["/health/*/db", []],
    [/^\/admin/i, ["/admin/users/edit", "/ADMIN/x"]],
    [/a/g, ["/health", "/health/db", "/admin/users/edit", "a\nb"]],
    ["*", all],
    ["a", []],
    ["/health.db", []],
  ])("%s", async (pattern, dropped) => {
    expect(await titles({ ignoreTransactions: [pattern] }, run)).toEqual(
      all.filter((name) => !(dropped as string[]).includes(name)),
    );
  });
  test("a hostile name takes a linear time", async () => {
    const start = performance.now();
    await titles({ ignoreTransactions: [`${"*a".repeat(50)}*b`] }, (client) => {
      client.setTransaction("a".repeat(100_000));
      client.captureMessage("x");
    });
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("a bad pattern", () => {
  const hostile = /x/;
  Object.defineProperty(hostile, Symbol.search, {
    value: () => {
      throw new Error("a pattern that throws");
    },
  });
  test.each(["ignoreErrors", "ignoreTransactions", "denyUrls", "allowUrls"] as const)(
    "of %s writes one line at the start and drops nothing",
    async (name) => {
      const bad = [null, undefined, 5, {}, hostile, ...(name === "allowUrls" ? [] : [""])];
      const { client, sent } = makeClient({ [name]: bad } as never);
      expect(lines(error)).toEqual([
        `[mothtrap] The SDK ignores a pattern of ${name}, because it is not a text or a RegExp.`,
      ]);
      client.captureException(at("one", "https://shop.example/app.js:1:1"));
      client.captureMessage("two");
      expect(await sentEvents(client, sent)).toHaveLength(2);
      expect(error).toHaveBeenCalledTimes(1);
    },
  );
  test("one text in the place of a list works", async () => {
    expect(
      await titles({ ignoreErrors: "noise" as never }, (client) => {
        client.captureMessage("noise");
        client.captureMessage("other");
      }),
    ).toEqual(["other"]);
  });
});

describe("the default noise filter", () => {
  const cases: [string, Error, boolean][] = [
    ["ResizeObserver loop limit", at("ResizeObserver loop limit exceeded"), true],
    [
      "ResizeObserver loop completed",
      at("ResizeObserver loop completed with undelivered notifications.", "https://a.test/:0:0"),
      true,
    ],
    ["Script error with no file", at("Script error.", "<anonymous>:0:0"), true],
    ["Script error with a file", at("Script error.", "https://a.test/a.js:1:2"), false],
    ["a text with Script error", at("Script error. Line 2", "<anonymous>:0:0"), false],
    ["Chrome extension", at("x", "f (chrome-extension://abc/content.js:1:2)"), true],
    [
      "extension under a native frame",
      at("x", "JSON.parse (<anonymous>)", "f (moz-extension://abc/content.js:1:2)"),
      true,
    ],
    ["Safari extension", at("x", "f (safari-web-extension://abc/content.js:1:2)"), true],
    ["Safari hidden URL", at("x", "f (webkit-masked-url://hidden/:1:2)"), true],
    [
      "app frame above an extension",
      at("x", "f (https://a.test/a.js:1:2)", "g (chrome-extension://abc/c.js:1:2)"),
      false,
    ],
    [
      "a function of the page that an extension wrapped",
      at(
        "x",
        "JSON.parse (<anonymous>)",
        "JSON.extParse [as parse] (chrome-extension://abc/c.js:1:2)",
        "f (https://a.test/a.js:1:2)",
      ),
      false,
    ],
    [
      "two extensions",
      at("x", "f (chrome-extension://abc/c.js:1:2)", "g (moz-extension://def/c.js:1:2)"),
      true,
    ],
    [
      "chunk load error",
      at("Loading chunk 12 failed.\n(error: https://a.test/12.js)", "https://a.test/a.js:1:2"),
      false,
    ],
    [
      "dynamic import error",
      at("Failed to fetch dynamically imported module: https://a.test/p.js"),
      false,
    ],
    ["the app talks of ResizeObserver", at("No ResizeObserver loop here"), false],
  ];
  test.each(cases)("%s", async (_, value, dropped) => {
    expect(await titles({}, (client) => client.captureException(value))).toHaveLength(
      dropped ? 0 : 1,
    );
    const off = await titles({ defaultIgnores: false }, (client) => client.captureException(value));
    expect(off).toHaveLength(1);
  });
});

describe("allowUrls and denyUrls", () => {
  const value = () =>
    at(
      "x",
      "JSON.parse (<anonymous>)",
      "new Promise (<anonymous>)",
      "f (https://cdn.test/a.js:1:2)",
    );
  test("use the newest frame that has a URL", async () => {
    const run = (client: sdk.Client) => client.captureException(value());
    expect(await titles({ denyUrls: ["cdn.test"] }, run)).toHaveLength(0);
    expect(await titles({ allowUrls: ["cdn.test"] }, run)).toHaveLength(1);
    expect(await titles({ allowUrls: ["shop.test"] }, run)).toHaveLength(0);
  });
  test("a list with no valid pattern has no effect, and an empty text allows each URL", async () => {
    const run = (client: sdk.Client) => client.captureException(value());
    const wrong = [new URL("https://shop.test"), null] as never[];
    expect(await titles({ allowUrls: wrong }, run)).toHaveLength(1);
    expect(lines(error)).toHaveLength(1);
    expect(await titles({ allowUrls: [...wrong, "shop.test"] }, run)).toHaveLength(0);
    expect(await titles({ allowUrls: [""] }, run)).toHaveLength(1);
    expect(await titles({ allowUrls: ["shop.test", ""] }, run)).toHaveLength(1);
    expect(await titles({ denyUrls: [""] }, run)).toHaveLength(1);
  });
  test("an error with no URL goes out", async () => {
    const run = (client: sdk.Client) =>
      client.captureException(at("x", "JSON.parse (<anonymous>)"));
    expect(await titles({ allowUrls: ["shop.test"], denyUrls: [/./] }, run)).toHaveLength(1);
  });
});

describe("debug", () => {
  const cases: [string, Partial<Options>, (client: sdk.Client) => void][] = [
    ["enabled: false", { enabled: false }, () => {}],
    ["minLevel", { minLevel: "fatal" }, () => {}],
    ["ignoreErrors", { ignoreErrors: [/./] }, () => {}],
    ["ignoreTransactions", { ignoreTransactions: [/secret/] }, (c) => c.setTransaction("secret")],
    ["sampleRate", { sampleRate: 0 }, () => {}],
    ["maxEventsPerPage", { maxEventsPerPage: 0 }, () => {}],
    ["beforeSend", { beforeSend: () => null }, () => {}],
    ["a full queue", { maxQueueSize: 0 }, () => {}],
    ["a full queue", { maxQueueBytes: 100 }, () => {}],
    ["denyUrls", { denyUrls: [/./] }, () => {}],
    ["allowUrls", { allowUrls: ["nothing"] }, () => {}],
  ];
  test.each(cases)("one line tells the cause: %s", async (cause, options, before) => {
    const { client, sent } = makeClient({ ...options, debug: true });
    before(client);
    client.captureException(at("secret", "https://a.test/a.js:1:2"));
    expect(await sentEvents(client, sent)).toEqual([]);
    expect(lines(log)).toEqual([
      `[mothtrap] debug: the SDK dropped the event. The cause is ${cause}.`,
    ]);
    expect(lines(log).join()).not.toMatch(/secret|mtp_/);
  });
  test("a second capture, a loop, a pause and a rate limit", async () => {
    const { client, sent } = makeClient({ debug: true }, [{ status: 429 }, new Error("down")]);
    const value = thrown("x");
    client.captureException(value);
    client.captureException(value);
    const context = { mechanism: { type: "onerror", handled: false } };
    client.captureException(at("loop"), context);
    client.captureException(at("loop"), context);
    expect(lines(log)).toEqual([
      "[mothtrap] debug: the SDK got this error before. It sends an error one time.",
      "[mothtrap] debug: the SDK dropped the event. The cause is a loop.",
    ]);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await client.flush(50);
    client.captureMessage("limited");
    expect(lines(log).at(-1)).toContain("The cause is a rate limit.");
    expect(sent).toHaveLength(1);
  });
  test("a hook that throws has its name in the lines", async () => {
    const hook = () => {
      throw new RangeError("Invalid time value");
    };
    await titles({ debug: true, beforeSend: hook, beforeBreadcrumb: hook }, (client) => {
      client.addBreadcrumb({ message: "a" });
      client.captureMessage("b");
      client.captureException(thrown("c"));
    });
    const cause = "threw RangeError: Invalid time value, so the";
    expect(lines(error)).toEqual([
      `[mothtrap] beforeBreadcrumb ${cause} breadcrumb is lost.`,
      `[mothtrap] beforeSend ${cause} event is lost.`,
    ]);
    const dropped = "[mothtrap] debug: the SDK dropped the event. The cause is beforeSend.";
    expect(lines(log)).toEqual([dropped, dropped]);
  });
  test("a fault of the SDK and an error that sampleRate dropped", async () => {
    const value = thrown("c");
    await titles({ debug: true }, (client) => {
      client.setExtra("a", 1);
      vi.spyOn(client as any, "contexts").mockImplementationOnce((() => {
        throw new Error("bug");
      }) as any);
      client.captureMessage("b");
    });
    expect(lines(error)).toEqual(["[mothtrap] captureMessage failed: Error: bug"]);
    await titles({ debug: true, sampleRate: 0 }, (client) => {
      client.captureException(value);
      client.options.sampleRate = 1;
      expect(client.captureException(value)).toBeUndefined();
    });
    expect(lines(log)).toEqual([
      "[mothtrap] debug: the SDK dropped the event. The cause is a fault.",
      "[mothtrap] debug: the SDK dropped the event. The cause is sampleRate.",
      "[mothtrap] debug: the SDK got this error before. It sends an error one time.",
    ]);
  });
  test("an SDK that is off", () => {
    const options = { url: "https://a.test", key: KEYS.browser, enabled: false };
    expect(sdk.init({ ...options, debug: true })).toBeUndefined();
    sdk.init(options);
    expect(lines(log)).toEqual([
      "[mothtrap] debug: the SDK sends nothing. The cause is enabled: false.",
    ]);
  });
  test("is off by default", async () => {
    await titles({ minLevel: "fatal" }, (client) => client.captureMessage("x"));
    expect(log).not.toHaveBeenCalled();
  });
  test("a dropped event builds nothing", () => {
    const { client } = makeClient({ ignoreErrors: ["x"], minLevel: "warning" });
    const stack = vi.fn(() => "");
    const value = Object.defineProperty(new Error("x"), "stack", { get: stack });
    client.captureException(value);
    const params = {
      get a() {
        return stack();
      },
    };
    client.captureMessage("{a}", "info", { params });
    expect(stack).not.toHaveBeenCalled();
  });
});

describe("the console of the app can call the SDK", () => {
  test("a log line starts no second line", () => {
    let calls = 0;
    log.mockImplementation(() => {
      calls++;
      if (calls < 50) client.captureMessage("again");
    });
    const { client } = makeClient({ debug: true, sampleRate: 0 });
    client.captureMessage("one");
    expect(calls).toBe(1);
  });
});

describe("tags", () => {
  test("go to each event, and the scope and the capture win", async () => {
    const { client, sent } = makeClient({
      tags: { region: "mx", app: "shop", none: undefined, step: "option" },
    });
    client.setTag("app", "scope");
    client.setTag("step", "scope");
    client.captureMessage("one", "info", { tags: { step: "capture" } });
    const [event] = await sentEvents(client, sent);
    expect(event?.tags).toEqual({ region: "mx", app: "scope", step: "capture" });
  });
});

describe("scrubAllow", () => {
  test("sends the exact names", async () => {
    const { client, sent } = makeClient({ scrubAllow: ["max_tokens"] });
    client.captureMessage("{maxTokens} {token}", "info", {
      params: { maxTokens: 5, token: "t" },
      extra: { max_tokens: 5, tokens: 6, author: "Ana", password: "p" },
    });
    const [event] = await sentEvents(client, sent);
    expect(event?.message?.formatted).toBe("5 [Filtered]");
    expect(event?.extra).toEqual({
      ...{ max_tokens: 5, tokens: "[Filtered]", author: "Ana", password: "[Filtered]" },
    });
  });
});

describe("the fields of an error", () => {
  const contexts = async (value: unknown, options: Partial<Options> = {}) => {
    const { client, sent } = makeClient(options);
    client.captureException(value);
    return (await sentEvents(client, sent))[0]?.contexts?.exception;
  };
  test("the safe list goes out, and nothing more", async () => {
    const value = Object.assign(new Error("x"), {
      ...{ code: "ECONNRESET", errno: -104, syscall: "read", status: 500, statusCode: 502 },
      ...{ config: { url: "u" }, email: "a@b.c", detail: "d" },
    });
    expect(await contexts(value)).toEqual({
      ...{ code: "ECONNRESET", errno: -104, syscall: "read", status: 500, statusCode: 502 },
    });
    expect(await contexts(new Error("x"))).toBeUndefined();
  });
  test("a long text, an object and a getter stay out", async () => {
    const getter = vi.fn(() => "E");
    const value = Object.assign(new Error("x"), { code: "x".repeat(65), status: { a: 1 } });
    Object.defineProperty(value, "errno", { get: getter, enumerable: true });
    expect(await contexts(value)).toBeUndefined();
    expect(await contexts(value, { sendErrorProperties: true })).toEqual({
      ...{ code: "x".repeat(65), status: { a: 1 } },
    });
    expect(getter).not.toHaveBeenCalled();
  });
  test("sendErrorProperties sends the own fields, but never a request", async () => {
    const value = Object.assign(new Error("x"), {
      ...{ code: "E", orderId: 7, password: "p", issues: [{ message: "bad", path: "a" }] },
      ...{ config: 1, request: 1, response: 1, headers: 1, _req: 1, rawHeaders: 1, body: 1 },
      deep: { response: { data: "secret" }, ok: true },
    });
    expect(await contexts(value, { sendErrorProperties: true })).toEqual({
      ...{ code: "E", orderId: 7, password: "[Filtered]", deep: { ok: true } },
      issues: [{ message: "bad", path: "a" }],
    });
  });
  test("a value that is not an object, and a hostile object", async () => {
    expect(await contexts("text", { sendErrorProperties: true })).toBeUndefined();
    expect(await contexts(null, { sendErrorProperties: true })).toBeUndefined();
    const hostile = new Proxy(new Error("x"), {
      getOwnPropertyDescriptor() {
        throw new Error("hostile");
      },
    });
    expect(await contexts(hostile)).toBeUndefined();
    const cycle: Error & { self?: unknown } = new Error("x");
    cycle.self = cycle;
    expect(await contexts(cycle, { sendErrorProperties: true })).toBeDefined();
  });
  test("the context of the app wins", async () => {
    const { client, sent } = makeClient();
    client.captureException(Object.assign(new Error("x"), { code: "E" }), {
      contexts: { exception: { mine: 1 } },
    });
    const [event] = await sentEvents(client, sent);
    expect(event?.contexts?.exception).toEqual({ mine: 1 });
  });
});

describe("the user that the app gives", () => {
  const user = async (value: User | null | "none", options: Partial<Options> = {}) => {
    // Without the option, the server adds the address. The other tests do not look at it.
    const { client, sent } = makeClient({ sendUserIp: false, ...options });
    if (value !== "none") client.setUser(value);
    client.captureMessage("x");
    return (await sentEvents(client, sent))[0]?.user;
  };
  const known = { email: "a@b.c", username: "ana", name: "Ana", ip_address: "1.2.3.4" };
  const own = {
    ...{ plan: "pro", phone: "+52 55 1234 5678", first_name: "Ana", work_email: "w@b.c" },
    ...{ last_login_ip: "1.2.3.4", birthday: "1 May", team: { name: "Core", owner: "a@b.c" } },
  };
  test("goes out complete with the default options", async () => {
    expect(await user({ id: 7, ...known, ...own })).toEqual({ id: "7", ...known, data: own });
  });
  test("the options for the user of the SDK change nothing", async () => {
    for (const value of [true, false]) {
      const options = { sendUserEmail: value, sendUserName: value };
      expect(await user({ id: 7, ...known, ...own }, options)).toEqual({
        ...{ id: "7", ...known, data: own },
      });
    }
  });
  test("ip_address of the app wins over the address that the server adds", async () => {
    for (const options of [{}, { sendUserIp: true }, { sendUserIp: false }])
      expect(await user({ id: 7, ip_address: "1.2.3.4" }, options)).toEqual({
        ...{ id: "7", ip_address: "1.2.3.4" },
      });
  });
  test("the server adds the address by default, also after setUser(null)", async () => {
    for (const sendUserIp of [undefined, true]) {
      const options = { sendUserIp } as Partial<Options>;
      expect(await user({ id: 7 }, options)).toEqual({ id: "7", infer_ip: true });
      expect(await user("none", options)).toEqual({ infer_ip: true });
      expect(await user(null, options)).toEqual({ infer_ip: true });
      const own = { id: 7, ip_address: "1.2.3.4" };
      expect(await user(own, options)).toEqual({ id: "7", ip_address: "1.2.3.4" });
    }
    expect(await user({ id: 7 }, { sendUserIp: false })).toEqual({ id: "7" });
    for (const none of ["none", null] as const)
      expect(await user(none, { sendUserIp: false })).toBeUndefined();
  });
  // The table of all the SDKs. See core/test/keys.test.ts.
  const personal = [
    ...table.user_name_option,
    ...table.user_email_option,
    ...table.user_ip_option,
    ...table.user_contact_filtered,
    ...table.user_stays,
  ];
  test.each(personal)("%s goes out, also in an object and in data", async (key) => {
    const field = { [key]: "v" };
    const inData = !(key in known);
    expect(await user({ id: 1, ...field })).toEqual({
      ...{ id: "1", ...(inData ? { data: field } : field) },
    });
    expect((await user({ id: 1, more: field }))?.data).toEqual({ more: field });
    expect((await user({ id: 1, data: field }))?.data).toEqual(field);
  });
  // These tests run the rules of the Node build. The server and Node send this name, and the browser
  // build filters it. See core/test/keys.test.ts.
  const credentials = table.filtered.filter((key) => key !== "authenticator");
  test.each(credentials)("%s is a credential, so it is filtered at each depth", async (key) => {
    const hidden = { [key]: "[Filtered]" };
    const secret = { [key]: "v" };
    const sent = await user({ id: 1, ...secret, more: { list: [secret] }, data: { in: secret } });
    expect(sent?.data).toEqual({ ...hidden, more: { list: [hidden] }, in: hidden });
  });
  test("scrubAllow keeps its names", async () => {
    const value = { id: 1, pin: "a", token: "b", more: { PIN: "c" } };
    expect((await user(value, { scrubAllow: ["pin"] }))?.data).toEqual({
      ...{ pin: "a", token: "[Filtered]", more: { PIN: "c" } },
    });
  });
  test("scrub: false sends data as it is, and filters the credentials next to it", async () => {
    const value = { id: 1, email: "a@b.c", password_hash: "h", data: { token: "mine" } };
    expect(await user(value, { scrub: false })).toEqual({
      ...{ id: "1", email: "a@b.c", data: { password_hash: "[Filtered]", token: "mine" } },
    });
  });
  test("data wins over a field with the same name", async () => {
    expect(await user({ id: 1, plan: "field", data: { plan: "data" } })).toEqual({
      ...{ id: "1", data: { plan: "data" } },
    });
  });
  test("null removes the user", async () => {
    const { client, sent } = makeClient();
    client.setUser({ id: 1, ...known });
    client.setUser(null);
    client.captureMessage("x");
    // The address of the app goes away too. The address of the request stays.
    expect((await sentEvents(client, sent))[0]?.user).toEqual({ infer_ip: true });
  });
  test("a field with a wrong type stays valid, and an empty field does not go out", async () => {
    const value = { id: 0, email: null, username: 5, name: { first: "Ana" }, ip_address: "" };
    expect(await user(value as never)).toEqual({
      ...{ id: "0", username: "5", data: { name: { first: "Ana" } } },
    });
  });
  test("each field keeps its limit", async () => {
    const long = "x".repeat(2000);
    const fields = { id: long, username: long, email: long, name: long, ip_address: long };
    const sent = await user({ ...fields, note: long });
    const sizes = Object.entries(sent ?? {}).map(([key, value]) => [key, String(value).length]);
    expect(Object.fromEntries(sizes.filter(([key]) => key !== "data"))).toEqual({
      ...{ id: 128, username: 128, email: 256, name: 256, ip_address: 45 },
    });
    expect(String(sent?.data?.note).length).toBe(1024);
  });
  test("a field with the name of a method of Object is only data", async () => {
    const fields = JSON.parse('{"id":1,"constructor":"a","__proto__":{"admin":true}}');
    const sent = await user(fields);
    expect(sent?.id).toBe("1");
    expect(sent?.data?.constructor).toBe("a");
    expect(({} as Record<string, unknown>).admin).toBeUndefined();
  });
  test("a record of a class gives only its id, and debug tells it", async () => {
    class Account {
      id = 7;
      email = "a@b.c";
      phone = "555";
    }
    expect(await user(new Account())).toEqual({ id: "7" });
    const { client } = makeClient({ debug: true });
    client.setUser(new Account());
    expect(lines(log)).toEqual([
      "[mothtrap] debug: setUser got an object of a class, so the SDK takes only its id.",
    ]);
    // An object with no prototype and a copy of the record are a choice of the app.
    expect(await user(Object.assign(Object.create(null), { id: 7, plan: "pro" }))).toEqual({
      ...{ id: "7", data: { plan: "pro" } },
    });
    expect(await user({ ...new Account() })).toMatchObject({ id: "7", email: "a@b.c" });
  });
  test("a later change of the object of the app does not change the user", async () => {
    const { client, sent } = makeClient();
    const value = { id: 1, email: "a@b.c" };
    client.setUser(value);
    value.email = "other@b.c";
    client.captureMessage("x");
    expect((await sentEvents(client, sent))[0]?.user?.email).toBe("a@b.c");
  });
  test("beforeSend gets the final user and can change it", async () => {
    let seen: unknown;
    const beforeSend = (event: MothtrapEvent) => {
      seen = structuredClone(event.user);
      delete event.user?.email;
      return event;
    };
    const sent = await user({ id: 7, email: "a@b.c", plan: "pro", token: "x" }, { beforeSend });
    const data = { plan: "pro", token: "[Filtered]" };
    expect(seen).toEqual({ id: "7", email: "a@b.c", data });
    expect(sent).toEqual({ id: "7", data });
  });
});

describe("the new data never costs the event or the data of the app", () => {
  // Each character has 3 bytes, so 100 values have 300 KB.
  const wide = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, "\u4e16".repeat(1000)]));
  const large = "x".repeat(2_000_000);
  const failure = () =>
    Object.assign(at("large"), { ...wide(100), code: "E1", text: large, list: [wide(100), large] });

  test("2 MB in each new field: extra, contexts and data are complete", async () => {
    const { client, sent } = makeClient({ sendErrorProperties: true, tags: { a: large } });
    const mine = wide(80);
    client.setUser({ id: 1, ...wide(100), big: large, data: { k1: "mine", plan: "pro" } });
    client.setExtra("mine", mine);
    client.setContext("shop", wide(80));
    client.setContext("cart", wide(80));
    client.addBreadcrumb({ message: "mine" });
    client.captureException(failure());
    const [event] = await sentEvents(client, sent);
    expect(event?.extra).toEqual({ mine });
    expect(Object.keys(event?.contexts?.shop ?? {})).toHaveLength(80);
    expect(Object.keys(event?.contexts?.cart ?? {})).toHaveLength(80);
    expect(event?.breadcrumbs).toHaveLength(1);
    expect(event?.user).toMatchObject({ id: "1", data: { k1: "mine", plan: "pro" } });
    expect(event?.contexts?.exception).toBeUndefined();
  });
  test("a context of the app with the name exception stays", async () => {
    const { client, sent } = makeClient();
    client.setContext("exception", { mine: "a" });
    client.setExtra("a", wide(80));
    client.setContext("b", wide(80));
    client.setContext("c", wide(80));
    client.setUser({ id: 1, more: wide(80), ...wide(90) });
    client.captureException(failure());
    const [event] = await sentEvents(client, sent);
    expect(event?.contexts?.exception).toEqual({ mine: "a" });
    expect(event?.extra).toBeDefined();
    expect(event?.user).toEqual({ id: "1", infer_ip: true, data: {} });
  });
  test("an event of a page that closes keeps extra and loses the new data", async () => {
    const { client, sent } = makeClient({ sendErrorProperties: true });
    const cart = Array.from({ length: 25 }, (_, i) => `${i}`.padEnd(1000, "."));
    client.setExtra("cart", cart);
    client.setUser({
      id: 1,
      note: { a: "x".repeat(1000), b: "x".repeat(1000), c: "x".repeat(1000) },
    });
    const error = failure();
    error.stack = `Error: large\n${"    at f (https://shop.test/assets/app.js:1:2)\n".repeat(50)}`;
    client.captureException(error);
    client.transport.flushQueue(true);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const event = sent[0]!.batch.items[0]!.data;
    expect(event.extra).toEqual({ cart });
    expect(event.exceptions?.[0]?.frames).toHaveLength(10);
  });
  test("an event of more than 1 MiB keeps 50 frames, and first loses extra", async () => {
    const { client, sent } = makeClient();
    client.setExtra("a", wide(90));
    client.setContext("b", wide(90));
    client.setContext("c", wide(90));
    client.setContext("d", wide(90));
    const error = new Error("large");
    error.stack = `Error: large\n${"    at f (https://shop.test/assets/app.js:1:2)\n".repeat(80)}`;
    client.captureException(error);
    const [event] = await sentEvents(client, sent);
    expect(event?.extra).toBeUndefined();
    expect(event?.exceptions?.[0]?.frames?.length).toBe(80);
    const own = error as Error & { code?: string };
    own.code = "E";
    const second = Object.assign(new Error("large"), { stack: error.stack });
    client.setContext("e", wide(90));
    client.setContext("f", wide(90));
    client.captureException(second);
    const last = (await sentEvents(client, sent)).at(-1);
    expect(last?.exceptions?.[0]?.frames).toHaveLength(50);
  });
  test("a page that closes sends the data of the capture, not the data of now", async () => {
    const store = { owner: "user A", pad: "x".repeat(1000) };
    const { client, sent } = makeClient({
      beforeSend: (event) => {
        event.extra = { store };
        return event;
      },
    });
    for (let i = 0; i < 50; i++) client.addBreadcrumb({ message: `${i} ${"y".repeat(800)}` });
    client.captureException(at("one"));
    store.owner = "user B";
    client.transport.flushQueue(true);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.batch.items[0]!.data.extra).toEqual({ store: { ...store, owner: "user A" } });
  });
  test.each([
    [10, 0],
    [6, 20],
  ])(
    "a page that closes sends %d errors with 50 frames and %d breadcrumbs",
    async (count, more) => {
      const { client, sent } = makeClient();
      const frame =
        "    at reconcileChildFibersImpl (https://shop.test/build/vendor-CyK3x9aQ.js:1:2)";
      for (let i = 0; i < more; i++) client.addBreadcrumb({ message: `click ${i}` });
      for (let i = 0; i < count; i++) {
        const error = new Error(`row ${i} failed`);
        error.stack = ["Error: x", ...Array.from({ length: 50 }, () => frame)].join("\n");
        client.captureException(error);
      }
      client.transport.flushQueue(true);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      const items = sent[0]!.batch.items.map((item) => item.data);
      expect(items).toHaveLength(count);
      for (const { exceptions, breadcrumbs = [] } of items) {
        expect(exceptions?.[0]?.frames).toHaveLength(10);
        expect(breadcrumbs).toHaveLength(more);
      }
    },
  );
  test("a small event keeps the new data in a page that closes", async () => {
    const { client, sent } = makeClient();
    client.setUser({ id: 1, plan: "pro" });
    client.captureException(Object.assign(at("small"), { code: "E1" }));
    client.transport.flushQueue(true);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const event = sent[0]!.batch.items[0]!.data;
    expect(event.contexts?.exception).toEqual({ code: "E1" });
    expect(event.user).toEqual({ id: "1", infer_ip: true, data: { plan: "pro" } });
  });
});

describe("a client on the page", () => {
  const started: sdk.Client[] = [];
  const start = (options: Partial<Options> = {}) => {
    const fake = fakeFetch();
    const client = sdk.init({
      ...{ url: "https://errors.example.com", key: KEYS.browser, fetch: fake.fetch },
      ...options,
    }) as sdk.Client;
    started.push(client);
    return { client, sent: fake.sent };
  };
  const errors = Error as { stackTraceLimit?: unknown };
  const before = errors.stackTraceLimit;
  afterEach(async () => {
    for (const client of started.splice(0)) await client.close(0);
    errors.stackTraceLimit = before;
  });

  test("a thrown string keeps its file and its line", async () => {
    const { client, sent } = start();
    const event = new ErrorEvent("error", {
      ...{ message: "Uncaught boom", filename: "https://a.test/a.js?t=1", lineno: 12, colno: 5 },
      error: "boom",
    });
    window.dispatchEvent(event);
    const [out] = await sentEvents(client, sent);
    expect(out?.exceptions).toEqual([
      {
        ...{ type: "Error", message: "Non-Error value: boom" },
        mechanism: { type: "onerror", handled: false, synthetic: true },
        frames: [
          { abs_path: "https://a.test/a.js", file: "https://a.test/a.js", line: 12, column: 5 },
        ],
      },
    ]);
  });
  test("a thrown string with no file has no frame", async () => {
    const { client, sent } = start();
    window.dispatchEvent(new ErrorEvent("error", { message: "Uncaught boom", error: "boom" }));
    const [out] = await sentEvents(client, sent);
    expect(out?.exceptions?.[0]).not.toHaveProperty("frames");
  });
  test("the noise of the window stays out", async () => {
    const { client, sent } = start();
    const noise = "ResizeObserver loop completed with undelivered notifications.";
    window.dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
    window.dispatchEvent(new ErrorEvent("error", { message: noise, filename: "https://a.test/" }));
    expect(await sentEvents(client, sent)).toEqual([]);
  });

  test("stackTraceLimit becomes 50, only from a smaller number", async () => {
    for (const [value, option, expected] of [
      [10, undefined, 50],
      [10, 30, 30],
      [10, false, 10],
      [100, undefined, 100],
      [Infinity, undefined, Infinity],
      [undefined, undefined, undefined],
      ["10", undefined, "10"],
      [10, "99", 10],
    ]) {
      errors.stackTraceLimit = value;
      const { client } = start({ stackTraceLimit: option as never });
      expect(errors.stackTraceLimit).toBe(expected);
      await client.close(0);
      expect(errors.stackTraceLimit).toBe(value);
    }
  });
  test("the events of a queue that fits keep their frames in a page that closes", async () => {
    const { client, sent } = makeClient();
    const error = new Error("one");
    error.stack = `Error: one\n${"    at f (https://shop.test/app.js:1:2)\n".repeat(50)}`;
    client.captureException(error);
    client.transport.flushQueue(true);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.batch.items[0]!.data.exceptions?.[0]?.frames).toHaveLength(50);
  });
  test("close keeps a limit that the app set later", async () => {
    errors.stackTraceLimit = 10;
    const { client } = start();
    errors.stackTraceLimit = 70;
    await client.close(0);
    expect(errors.stackTraceLimit).toBe(70);
  });
});
