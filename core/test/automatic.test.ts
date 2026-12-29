// The values that the SDK reads by itself: the console, the fields of an error.
import { types } from "node:util";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { consoleCrumb, consoleMethods } from "../src/crumbs";
import { runtime } from "../src/runtime";
import { hideSecrets } from "../src/secrets";
import { keyRule, sendAll } from "../src/serialize";
import { errorFields } from "../src/stack";
import { uuid } from "../src/uuid";

const rule = keyRule();
const line = (...args: unknown[]) => consoleCrumb("warn", args, rule).message!;

const { isProxy } = runtime;
beforeAll(() => {
  runtime.isProxy = types.isProxy;
});
afterAll(() => {
  runtime.isProxy = isProxy;
});

describe("a console breadcrumb runs no code of the app", () => {
  const trap = vi.fn();
  const handler: ProxyHandler<object> = new Proxy({}, { get: (_, name) => () => trap(name) });
  const proxy = () => new Proxy({ a: 1 }, handler);

  test.each<[string, () => unknown, string]>([
    ["a Proxy", proxy, "[Proxy]"],
    ["a Proxy of a function", () => new Proxy(() => {}, handler), "[Proxy]"],
    ["a Proxy of an error", () => new Proxy(new Error("x"), handler), "[Proxy]"],
    ["a Proxy in an object", () => ({ a: { b: [proxy()] } }), '{"a":{"b":["[Proxy]"]}}'],
    ["a Proxy as the prototype", () => Object.create(proxy()), "[Proxy]"],
    ["a Proxy in a ref of Vue", () => ({ __v_isRef: true, _value: proxy() }), "[Proxy]"],
    ["a ref of Vue", () => ({ __v_isRef: true, _value: { a: 1 } }), '{"a":1}'],
    ["a component of Vue", () => ({ __isVue: true }), "[Vue component]"],
    ["an error", () => new TypeError("bad"), "TypeError: bad"],
    [
      "an error of the runtime",
      () => new DOMException("stopped", "AbortError"),
      "AbortError: stopped",
    ],
    [
      "an error in an object",
      () => ({ e: new Error("bad") }),
      '{"e":{"name":"Error","message":"bad"}}',
    ],
  ])("%s", (_, make, expected) => {
    expect(line(make())).toBe(expected);
    expect(trap).not.toHaveBeenCalled();
  });

  test("the getters of a class", () => {
    const read = vi.fn(() => "app");
    class Lazy {
      // @ts-expect-error A JavaScript app can do it.
      static get name() {
        return read();
      }
      get _value() {
        return read();
      }
      get __v_raw() {
        return read();
      }
      get __v_isRef() {
        return read();
      }
      get __isVue() {
        return read();
      }
      get [Symbol.toStringTag]() {
        return read();
      }
    }
    class Bad extends Error {
      override get name() {
        return read();
      }
      override get message() {
        return read();
      }
    }
    expect(line(new Lazy(), Lazy, new Bad())).toBe("{} [Function anonymous] Error: [Getter]");
    expect(read).not.toHaveBeenCalled();
  });
});

describe("the console methods of the option", () => {
  test.each<[unknown, string[]]>([
    [undefined, ["warn", "error"]],
    [true, ["debug", "info", "log", "warn", "error"]],
    [false, []],
    ["warn", ["warn"]],
    [["error", "none", 5], ["error"]],
    [null, []],
    [5, []],
    [{ a: 1 }, []],
  ])("%s", (option, expected) => expect(consoleMethods(option)).toEqual(expected));
});

describe("the rules for the values come before the cut", () => {
  test.each([
    "postgres://admin:hunter2xyz@db.internal:5432/app",
    "sk_live_hunter2abcdefghijklmnop",
    "Bearer hunter2.abcdefghijkl",
    "Basic YWRtaW46aHVudGVyMg==",
  ])("%s at each place around the cut", (secret) => {
    const parts = secret.match(/hunter2|YWRtaW46/)![0];
    for (let shift = 0; shift <= secret.length; shift++) {
      const text = `${"x ".repeat(512 - Math.ceil(shift / 2))}${secret}`;
      for (const value of [text, { note: text }, new Error(text)])
        expect(line(value)).not.toContain(parts.slice(0, 6));
    }
  });
  test("a secret in two values of the call", () => {
    expect(line("Bearer", "abc123def456")).toBe("Bearer [Filtered]");
  });
  test("scrub: false keeps the text", () => {
    const text = "Basic YWRtaW46aHVudGVyMg==";
    expect(consoleCrumb("warn", [text, { text }], sendAll).message).toBe(
      `${text} {"text":"${text}"}`,
    );
  });
});

test.each([
  ["Basic YWRtaW46aHVudGVyMg==", "Basic [Filtered]"],
  ["header Basic dXNlcjpwYXNz end", "header Basic [Filtered] end"],
  ["Basic authentication failed", "Basic authentication failed"],
  [
    "see https://a.test/cb?access_token=opaque_1&page=2",
    "see https://a.test/cb?access_token=[Filtered]&page=2",
  ],
  ["/cb?page=2&code=abc#x", "/cb?page=2&code=[Filtered]"],
  ["/s;jsessionid=1A53/x", "/s;jsessionid=[Filtered]"],
  ["/list?sort=name&author=Ana&country[code]=mx", "/list?sort=name&author=Ana&country[code]=mx"],
  ["code=5 and token=none", "code=5 and token=none"],
])("hideSecrets: %s", (text, expected) => expect(hideSecrets(text)).toBe(expected));

describe("the fields of an error", () => {
  test("the status of the class of the error, with no getter", () => {
    const read = vi.fn(() => 500);
    class NotFound extends Error {}
    Object.assign(NotFound.prototype, { status: 404, statusCode: 404, expose: true });
    Object.defineProperty(NotFound.prototype, "code", { get: read });
    expect(errorFields(new NotFound("x"), false, rule)).toEqual({ status: 404, statusCode: 404 });
    expect(errorFields(Object.assign(new NotFound("x"), { id: 7 }), true, rule)).toEqual({
      ...{ status: 404, statusCode: 404, id: 7 },
    });
    expect(read).not.toHaveBeenCalled();
  });
  test("a request, an answer, the headers and a body stay out, also in a longer name", () => {
    const value = { a: "secret" };
    const fields = {
      ...{ config: value, request: value, response: value, headers: value, body: value },
      ...{ doc: value, content: value, resp: value, req: value, history: value },
      ...{ args: value, kwargs: value, errorContent: value },
      ...{ requestHeaders: value, responseBody: value, requestBodyValues: value, _res: value },
      ...{ response_data: value, $response: value, RAWHeaders: value, httpResponse: value },
      ...{ responsebody: value, reqData: value, "x-config": value },
    };
    const error = Object.assign(new Error("x"), fields, {
      ...{ deep: { ...fields, ok: 1 }, map: new Map(Object.entries({ ...fields, ok: 1 })) },
      ...{ reason: "a", resource: "b", region: "c", configuration: "d" },
    });
    expect(errorFields(error, true, rule)).toEqual({
      ...{ deep: { ok: 1 }, map: { ok: 1 } },
      ...{ reason: "a", resource: "b", region: "c", configuration: "d" },
    });
  });
  test("the event has the name, the message and the stack in another place", () => {
    const error = Object.assign(new Error("x", { cause: "why" }), { id: 7 });
    for (const name of ["name", "message", "stack", "cause", "errors"])
      Object.defineProperty(error, name, { value: "known", enumerable: true });
    expect(errorFields(error, true, rule)).toEqual({ id: 7 });
  });
  test("a hostile error has no fields, and it throws nothing", () => {
    const fail = () => {
      throw new RangeError("Invalid time value");
    };
    const handler = { getOwnPropertyDescriptor: fail, ownKeys: fail, getPrototypeOf: fail };
    expect(errorFields(new Proxy(new Error("x"), handler), true, rule)).toBeUndefined();
    runtime.isProxy = () => false;
    expect(errorFields(new Proxy(new Error("x"), handler), true, rule)).toBeUndefined();
    runtime.isProxy = types.isProxy;
    const nested = Object.assign(new Error("x"), { a: new Proxy({}, handler), id: 7 });
    expect(errorFields(nested, true, rule)).toEqual({ a: "[Proxy]", id: 7 });
  });
});

test("the id of a page with no HTTPS uses the random numbers of crypto", () => {
  const random = vi.spyOn(Math, "random");
  const { crypto } = globalThis;
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
  const ids = Array.from({ length: 200 }, uuid);
  vi.unstubAllGlobals();
  for (const id of ids)
    expect(id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-8[\da-f]{3}-[\da-f]{12}$/);
  expect(new Set(ids).size).toBe(200);
  expect(random).not.toHaveBeenCalled();
});
