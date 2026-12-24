// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import {
  bareUrl,
  isSensitiveKey,
  normalize,
  normalizeMap,
  safeText,
  sendAll,
} from "../src/serialize";

describe("normalize", () => {
  test("strings stop at 1,024 characters", () => {
    const value = normalize("x".repeat(5000)) as string;
    expect(value).toHaveLength(1024);
    expect(value.endsWith("...")).toBe(true);
  });

  test("depth stops at 5", () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    expect(normalize(deep)).toEqual({ a: { b: { c: { d: { e: "[Truncated]" } } } } });
  });

  test("objects and lists keep 100 entries", () => {
    const wide = Object.fromEntries(Array.from({ length: 500 }, (_, n) => [`k${n}`, n]));
    expect(Object.keys(normalize(wide) as object)).toHaveLength(100);
    expect(normalize(Array.from({ length: 500 }, (_, n) => n))).toHaveLength(100);
  });

  test("a circular reference becomes [Circular]", () => {
    const value: Record<string, unknown> = { name: "a" };
    value.self = value;
    expect(normalize(value)).toEqual({ name: "a", self: "[Circular]" });
  });

  test("a value that appears two times is not circular", () => {
    const shared = { n: 1 };
    expect(normalize({ a: shared, b: shared })).toEqual({ a: { n: 1 }, b: { n: 1 } });
  });

  test("special values become strings", () => {
    const value = normalize({
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      big: 10n,
      fn: function charge() {},
      date: new Date("2026-12-16T10:00:00.000Z"),
      error: new RangeError("bad"),
      node: document.createElement("div"),
      nothing: undefined,
      list: [undefined, 1],
    });
    expect(value).toEqual({
      nan: "NaN",
      inf: "Infinity",
      big: "10",
      fn: "[Function charge]",
      date: "2026-12-16T10:00:00.000Z",
      error: { name: "RangeError", message: "bad" },
      node: "[DIV]",
      list: [null, 1],
    });
  });

  test("a very large object graph stays small and fast", () => {
    // A shared subtree: 200 keys on 6 levels is 200^6 values to a naive walk.
    const make = (depth: number): unknown => {
      if (depth === 0) return "x".repeat(10_000);
      const child = make(depth - 1);
      return Object.fromEntries(Array.from({ length: 200 }, (_, n) => [`k${n}`, child]));
    };
    const huge = { a: make(6) };
    const started = Date.now();
    const out = JSON.stringify(normalize(huge));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(out.length).toBeLessThan(1024 * 1024);
  });

  test("a getter that throws does not break the serializer", () => {
    const value = {
      get bad() {
        throw new Error("no");
      },
      ok: 1,
    };
    expect(normalize(value)).toEqual({ bad: "[Unreadable]", ok: 1 });
  });

  test("binary data becomes its type and its size", () => {
    expect(
      normalize({
        bytes: new Uint8Array(20_000_000),
        floats: new Float64Array(4),
        buffer: new ArrayBuffer(16),
        view: new DataView(new ArrayBuffer(8)),
      }),
    ).toEqual({
      bytes: "[Uint8Array 20000000]",
      floats: "[Float64Array 32]",
      buffer: "[ArrayBuffer 16]",
      view: "[DataView 8]",
    });
  });

  test("the budget counts each value and each character", () => {
    let reads = 0;
    const item = () =>
      Object.defineProperty({}, "v", {
        enumerable: true,
        get: () => {
          reads++;
          return "x".repeat(1000);
        },
      });
    const wide = Array.from({ length: 100 }, () => Array.from({ length: 100 }, item));
    const out = JSON.stringify(normalize(wide));
    expect(reads).toBeLessThan(300);
    expect(out.length).toBeLessThan(300 * 1024);
    reads = 0;
    const numbers = Array.from({ length: 100 }, () => Array.from({ length: 100 }, () => 1));
    expect(JSON.stringify(normalize({ a: numbers, b: numbers })).match(/1/g)?.length).toBeLessThan(
      5001,
    );
  });

  test("a quiet call has a small budget and runs no accessor of the app", () => {
    const get = vi.fn(() => 1);
    const value = { text: Array.from({ length: 100 }, () => "x".repeat(1000)) };
    Object.defineProperty(value, "computed", { enumerable: true, get });
    const out = JSON.stringify(normalize({ computed: 0, ...{ value } }, undefined, true));
    expect(get).not.toHaveBeenCalled();
    expect(out.length).toBeLessThan(20 * 1024);
    expect(
      normalize(Object.defineProperty({}, "a", { enumerable: true, get }), undefined, true),
    ).toEqual({ a: "[Getter]" });
  });

  test("safeText never throws", () => {
    expect(safeText(Object.create(null))).toBe("[No text]");
    expect(safeText(Symbol("s"))).toBe("Symbol(s)");
    expect(safeText(5)).toBe("5");
  });

  test("sensitive keys become [Filtered]", () => {
    expect(
      normalize({
        password: "hunter2",
        "X-Api-Key": "k",
        "Client Secret": "s",
        sessionId: 3,
        name: "Ana",
      }),
    ).toEqual({
      password: "[Filtered]",
      "X-Api-Key": "[Filtered]",
      "Client Secret": "[Filtered]",
      sessionId: "[Filtered]",
      name: "Ana",
    });
    expect(normalize({ password: "hunter2" }, sendAll)).toEqual({ password: "hunter2" });
  });

  test("the sensitive words are the words of the server rule", () => {
    for (const key of [
      "passwd",
      "pwd",
      "token",
      "apikey",
      "access-key",
      "auth",
      "credentials",
      "cookie",
      "csrf",
      "xsrf",
      "private_key",
      "credit_card",
      "card_number",
      "cvv",
      "ssn",
    ]) {
      expect(isSensitiveKey(key), key).toBe(true);
    }
    expect(isSensitiveKey("order_id")).toBe(false);
  });

  test.each([
    ...["pass", "user_pass", "userPass", "PASS", "passphrase", "pass-phrase", "passPhrase"],
    ...["cardnumber", "cardNumber", "card-number", "card number", "cc-number", "ccnumber"],
    ...["cvc", "card_cvc", "cvv", "otp", "sms-otp", "smsOtp", "pin", "card.pin", "userPIN"],
    ...["signature", "X-Signature", "encryption_key", "encryptionKey"],
  ])("the key %s is sensitive", (key) => {
    expect(isSensitiveKey(key)).toBe(true);
  });

  test.each([
    ...["passenger", "passengers", "pinned", "shipping", "compass", "opinion", "opinions"],
    ...["spin", "Spin", "bypass", "encompass", "pass_count", "pins", "code"],
    ...["errorCode", "card", "design", "assign", "account"],
  ])("the key %s is not sensitive", (key) => {
    expect(isSensitiveKey(key)).toBe(false);
  });

  test("normalizeMap returns undefined for an empty map", () => {
    expect(normalizeMap({})).toBeUndefined();
    expect(normalizeMap(undefined)).toBeUndefined();
  });
});

describe("values with no fields of their own", () => {
  test("a collection keeps its entries, and the scrub filters its keys", () => {
    const form = new FormData();
    form.set("city", "Oaxaca");
    form.set("password", "hunter2");
    expect(
      normalize({
        map: new Map<string, unknown>([
          ["a", { b: 1 }],
          ["api_key", "k"],
        ]),
        set: new Set([1, "two"]),
        headers: new Headers({ Authorization: "Bearer x", Accept: "text/html" }),
        form,
        params: new URLSearchParams("page=2&token=SECRET"),
      }),
    ).toEqual({
      map: { a: { b: 1 }, api_key: "[Filtered]" },
      set: [1, "two"],
      headers: { authorization: "[Filtered]", accept: "text/html" },
      form: { city: "Oaxaca", password: "[Filtered]" },
      params: { page: "2", token: "[Filtered]" },
    });
  });

  test("a URL has no query string, and another native object gives its type", () => {
    expect(
      normalize({
        url: new URL("https://me:pw@api.example/x?token=SECRET#y"),
        promise: Promise.resolve(1),
        weak: new WeakMap(),
        empty: {},
        list: [],
      }),
    ).toEqual({
      url: "https://api.example/x",
      promise: "[Promise]",
      weak: "[WeakMap]",
      empty: {},
      list: [],
    });
  });

  test("a large Map stops at the limit, and a Map in itself is circular", () => {
    let reads = 0;
    const large = new Map(Array.from({ length: 1000 }, (_, n) => [`k${n}`, n]));
    const entries = large.entries.bind(large);
    large.entries = function* () {
      for (const entry of entries()) {
        reads++;
        yield entry;
      }
    } as typeof large.entries;
    expect(Object.keys(normalize(large) as object)).toHaveLength(100);
    expect(reads).toBeLessThanOrEqual(100);
    const self = new Map<string, unknown>();
    self.set("self", self);
    expect(normalize(self)).toEqual({ self: "[Circular]" });
  });
});

test("a value with a trap that throws does not lose the other values", () => {
  const fail = () => {
    throw new Error("trap");
  };
  const out = normalizeMap({
    get: new Proxy({ a: 1 }, { get: fail }),
    keys: new Proxy({ a: 1 }, { ownKeys: fail }),
    list: [new Proxy({}, { ownKeys: fail }), 2],
    kept: "yes",
  });
  expect(out).toEqual({
    get: "[Unreadable]",
    keys: "[Unreadable]",
    list: ["[Unreadable]", 2],
    kept: "yes",
  });
});

describe("the privacy and the budget of native objects", () => {
  test("a URL in Headers has no query string", () => {
    const headers = new Headers({
      referer: "https://app.example/reset?token=abc",
      location: "/next?code=1#x",
      "x-note": "what? yes",
    });
    expect(normalize(headers)).toEqual({
      referer: "https://app.example/reset",
      location: "/next",
      "x-note": "what? yes",
    });
  });

  test("code is a secret in URLSearchParams only", () => {
    expect(normalize(new URLSearchParams("code=abc&page=2"))).toEqual({
      code: "[Filtered]",
      page: "2",
    });
    expect(normalize({ code: "E42", map: new Map([["code", "E42"]]) })).toEqual({
      code: "E42",
      map: { code: "E42" },
    });
    expect(normalize(new URLSearchParams("code=abc"), sendAll)).toEqual({ code: "abc" });
  });

  test.each<[string, () => object]>([
    ["URL", () => new URL(`https://a.example/${"x".repeat(2000)}`)],
    ["Response", () => ({ [Symbol.toStringTag]: "Response", url: `/${"x".repeat(2000)}` })],
    ["Event", () => ({ [Symbol.toStringTag]: "Event", type: "x".repeat(2000) })],
    ["Error", () => new Error("x".repeat(2000))],
    ["Error name", () => Object.assign(new Error("a"), { name: "x".repeat(2000) })],
    ["Symbol", () => Symbol("x".repeat(2000)) as unknown as object],
    ["function name", () => Object.defineProperty(() => {}, "name", { value: "x".repeat(2000) })],
  ])("the text of a %s counts in the budget of the characters", (_, make) => {
    const size = (value: unknown) => JSON.stringify(normalize(value)).length;
    const list = Array.from({ length: 50 }, () => Array.from({ length: 100 }, () => make()));
    expect(size(list)).toBeLessThan(300 * 1024);
  });

  test("bareUrl removes the user info of the host only", () => {
    expect(bareUrl("https://ana:pw@h.example/a?b#c")).toBe("https://h.example/a");
    expect(bareUrl("//ana@h.example/a")).toBe("//h.example/a");
    expect(bareUrl("/files//ana@h.example/a")).toBe("/files//ana@h.example/a");
    expect(bareUrl("https://h.example/users/ana@h.example")).toBe(
      "https://h.example/users/ana@h.example",
    );
  });
});
