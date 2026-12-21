// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import { isSensitiveKey, normalize, normalizeMap } from "../src/serialize";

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
    expect(normalize({ password: "hunter2" }, false)).toEqual({ password: "hunter2" });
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

  test("normalizeMap returns undefined for an empty map", () => {
    expect(normalizeMap({})).toBeUndefined();
    expect(normalizeMap(undefined)).toBeUndefined();
  });
});
