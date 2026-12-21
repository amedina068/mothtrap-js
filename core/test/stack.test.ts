import { describe, expect, test } from "vitest";
import { parseStack, toExceptions } from "../src/stack";

describe("parseStack", () => {
  test("V8 frames, newest first", () => {
    const stack = [
      "Error: boom",
      "    at charge (https://shop.example.com/build/assets/app-3f9c2a1b.js?v=12:10:5)",
      "    at async HTMLButtonElement.onClick (https://shop.example.com/build/assets/app-3f9c2a1b.js:20:7)",
      "    at https://shop.example.com/checkout:3:1",
      "    at Array.map (<anonymous>)",
      "    at new Cart (https://shop.example.com/cart.js:1:2)",
    ].join("\n");
    expect(parseStack(stack)).toEqual([
      {
        function: "charge",
        abs_path: "https://shop.example.com/build/assets/app-3f9c2a1b.js",
        file: "https://shop.example.com/build/assets/app-3f9c2a1b.js",
        line: 10,
        column: 5,
      },
      {
        function: "HTMLButtonElement.onClick",
        abs_path: "https://shop.example.com/build/assets/app-3f9c2a1b.js",
        file: "https://shop.example.com/build/assets/app-3f9c2a1b.js",
        line: 20,
        column: 7,
      },
      {
        abs_path: "https://shop.example.com/checkout",
        file: "https://shop.example.com/checkout",
        line: 3,
        column: 1,
      },
      { function: "Array.map" },
      {
        function: "new Cart",
        abs_path: "https://shop.example.com/cart.js",
        file: "https://shop.example.com/cart.js",
        line: 1,
        column: 2,
      },
    ]);
  });

  test("a V8 eval frame uses the eval call site", () => {
    const [frame] = parseStack(
      "    at eval (eval at run (https://x.example/a.js:5:9), <anonymous>:1:1)",
    );
    expect(frame).toMatchObject({
      function: "eval",
      abs_path: "https://x.example/a.js",
      line: 5,
      column: 9,
    });
  });

  test("SpiderMonkey and JavaScriptCore frames", () => {
    const stack = [
      "charge@https://shop.example.com/app.js:10:5",
      "onClick/<@https://shop.example.com/app.js:20:7",
      "@https://shop.example.com/app.js:30:1",
      "global code@https://shop.example.com/index.html:4:2",
      "map@[native code]",
    ].join("\n");
    expect(parseStack(stack)).toEqual([
      {
        function: "charge",
        abs_path: "https://shop.example.com/app.js",
        file: "https://shop.example.com/app.js",
        line: 10,
        column: 5,
      },
      {
        function: "onClick/<",
        abs_path: "https://shop.example.com/app.js",
        file: "https://shop.example.com/app.js",
        line: 20,
        column: 7,
      },
      {
        abs_path: "https://shop.example.com/app.js",
        file: "https://shop.example.com/app.js",
        line: 30,
        column: 1,
      },
      {
        abs_path: "https://shop.example.com/index.html",
        file: "https://shop.example.com/index.html",
        line: 4,
        column: 2,
      },
      { function: "map" },
    ]);
  });

  test("Vite dev server URLs keep the path and lose the query", () => {
    const [frame] = parseStack(
      "    at setup (http://localhost:5173/src/components/Cart.vue?t=1734300000000:12:3)",
    );
    expect(frame.file).toBe("http://localhost:5173/src/components/Cart.vue");
    expect(frame.abs_path).toBe("http://localhost:5173/src/components/Cart.vue");
  });

  test("abs_path has no query string and no fragment (J8)", () => {
    const [frame] = parseStack("    at f (https://shop.example.com/app.js?token=SECRET#frag:1:2)");
    expect(frame).toMatchObject({ abs_path: "https://shop.example.com/app.js", line: 1 });
    expect(JSON.stringify(frame)).not.toContain("SECRET");
  });

  test("a stack with more than 250 frames keeps the 200 newest and the 50 oldest", () => {
    const lines = Array.from(
      { length: 300 },
      (_, n) => `    at f${n} (https://x.example/a.js:${n + 1}:1)`,
    );
    const frames = parseStack(lines.join("\n"));
    expect(frames).toHaveLength(250);
    expect(frames[0].function).toBe("f0");
    expect(frames[199].function).toBe("f199");
    expect(frames[200].function).toBe("f250");
    expect(frames[249].function).toBe("f299");
  });

  test("a value that is not a string gives no frames", () => {
    expect(parseStack(undefined)).toEqual([]);
    expect(parseStack(42)).toEqual([]);
  });
});

describe("toExceptions", () => {
  test("the cause chain is newest first", () => {
    const inner = new TypeError("inner");
    const outer = new Error("outer", { cause: inner });
    const list = toExceptions(outer, { type: "generic", handled: true });
    expect(list.map((e) => [e.type, e.message])).toEqual([
      ["Error", "outer"],
      ["TypeError", "inner"],
    ]);
    expect(list[0].mechanism).toEqual({ type: "generic", handled: true });
    expect(list[1].mechanism).toBeUndefined();
  });

  test("a cause loop stops", () => {
    const a = new Error("a");
    const b = new Error("b", { cause: a });
    (a as Error & { cause: unknown }).cause = b;
    expect(toExceptions(a, { type: "generic" })).toHaveLength(2);
  });

  test("the chain stops at 10", () => {
    let error = new Error("0");
    for (let n = 1; n < 15; n++) error = new Error(String(n), { cause: error });
    expect(toExceptions(error, { type: "generic" })).toHaveLength(10);
  });

  test("a value that is not an Error is synthetic", () => {
    const [exception] = toExceptions(
      { reason: "nope" },
      { type: "onunhandledrejection", handled: false },
    );
    expect(exception).toEqual({
      type: "Error",
      message: 'Non-Error value: {"reason":"nope"}',
      mechanism: { type: "onunhandledrejection", handled: false, synthetic: true },
    });
  });

  test("a string value keeps its text", () => {
    expect(toExceptions("plain text", { type: "generic" })[0].message).toBe(
      "Non-Error value: plain text",
    );
  });
});
