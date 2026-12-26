import { afterEach, describe, expect, test, vi } from "vitest";
import { exceptionTreeErrors } from "../../.mothtrap-protocol/contract/server/server.mjs";
import { runtime } from "../src/runtime";
import { debugMeta, parseStack, toExceptions } from "../src/stack";
import type { ExceptionValue } from "../src/types";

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

  test("a V8 eval frame keeps the parentheses of the URL", () => {
    const at = (where: string) => parseStack(`    at eval (${where})`)[0];
    expect(
      at("eval at run (webpack-internal:///(rsc)/./app/page.tsx:5:9), <anonymous>:1:1"),
    ).toEqual({
      function: "eval",
      abs_path: "webpack-internal:///(rsc)/./app/page.tsx",
      file: "webpack-internal:///(rsc)/./app/page.tsx",
      line: 5,
      column: 9,
    });
    expect(at("eval at a (eval at b (https://x.example/a.js:7:1)), <anonymous>:1:1")?.line).toBe(7);
  });

  test("a hostile eval line takes a linear time", () => {
    // The time of the first pattern was quadratic. The limit is wide.
    const started = Date.now();
    parseStack(`Error\n    at eval (eval at ${"(".repeat(200_000)})`);
    expect(Date.now() - started).toBeLessThan(3000);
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
  test("only the first value gets the place that the browser gives", () => {
    const event = Object.assign(new Event("error"), { error: "a text" });
    const place = "Error\n    at https://a.test/a.js:3:7";
    const list = toExceptions(event, { type: "onerror", handled: false }, undefined, place);
    expect(list.map(({ frames }) => frames?.[0]?.line)).toEqual([3, undefined]);
  });

  // The tree rules of PROTOCOL.md, section 10, as the reference server checks them.
  const valid = (exceptions: ExceptionValue[]) =>
    expect(exceptionTreeErrors({ exceptions })).toEqual([]);
  const links = (exceptions: ExceptionValue[]) =>
    exceptions.map((e) => [e.message, e.mechanism?.source, e.mechanism?.parent_id]);

  test("one exception has no source, no exception_id and no parent_id", () => {
    const list = toExceptions(new Error("alone"), { type: "generic", handled: true });
    expect(list).toHaveLength(1);
    expect(list[0].mechanism).toEqual({ type: "generic", handled: true });
  });

  test("the cause chain is newest first, with the 1.3 fields", () => {
    const inner = new TypeError("inner");
    const outer = new Error("outer", { cause: inner });
    const list = toExceptions(outer, { type: "generic", handled: true });
    expect(list.map((e) => [e.type, e.message])).toEqual([
      ["Error", "outer"],
      ["TypeError", "inner"],
    ]);
    expect(list[0].mechanism).toEqual({ type: "generic", handled: true, exception_id: 0 });
    expect(list[1].mechanism).toEqual({
      type: "chained",
      source: "cause",
      exception_id: 1,
      parent_id: 0,
    });
    valid(list);
  });

  test("the mechanism of the caller does not change", () => {
    const mechanism = { type: "generic" };
    toExceptions(new Error("a", { cause: new Error("b") }), mechanism);
    expect(mechanism).toEqual({ type: "generic" });
  });

  test("an AggregateError is a group, and its members come in the order of the group", () => {
    const group = new AggregateError([new Error("first"), new RangeError("second")], "group");
    const list = toExceptions(group, { type: "onerror", handled: false });
    expect(list[0].mechanism).toEqual({
      type: "onerror",
      handled: false,
      exception_id: 0,
      is_exception_group: true,
    });
    expect(list[0].type).toBe("AggregateError");
    expect(links(list)).toEqual([
      ["group", undefined, undefined],
      ["first", "errors[0]", 0],
      ["second", "errors[1]", 0],
    ]);
    expect(list[1].mechanism?.type).toBe("chained");
    valid(list);
  });

  test("the walk is depth first: the members, then the cause", () => {
    const group = new AggregateError(
      [new Error("first", { cause: new Error("first cause") }), new Error("second")],
      "group",
      { cause: new Error("group cause") },
    );
    const list = toExceptions(group, { type: "generic" });
    expect(links(list)).toEqual([
      ["group", undefined, undefined],
      ["first", "errors[0]", 0],
      ["first cause", "cause", 1],
      ["second", "errors[1]", 0],
      ["group cause", "cause", 0],
    ]);
    expect(list.map((e) => e.mechanism?.exception_id)).toEqual([0, 1, 2, 3, 4]);
    valid(list);
  });

  test("a group in a cause is also a group", () => {
    const list = toExceptions(
      new Error("outer", { cause: new AggregateError([new Error("member")], "inner group") }),
      { type: "generic" },
    );
    expect(list[1].mechanism).toMatchObject({ source: "cause", is_exception_group: true });
    expect(links(list)[2]).toEqual(["member", "errors[0]", 1]);
    valid(list);
  });

  test("a group with no member still is a group", () => {
    const list = toExceptions(new AggregateError([], "empty"), { type: "generic" });
    expect(list).toHaveLength(1);
    expect(list[0].mechanism).toEqual({ type: "generic", is_exception_group: true });
  });

  test("an error with an errors array that is not an AggregateError is not a group", () => {
    const error = Object.assign(new Error("validation"), { errors: [{ field: "email" }] });
    const list = toExceptions(error, { type: "generic" });
    expect(list).toHaveLength(1);
    expect(list[0].mechanism?.is_exception_group).toBeUndefined();
  });

  test("a cause loop stops", () => {
    const a = new Error("a");
    const b = new Error("b", { cause: a });
    (a as Error & { cause: unknown }).cause = b;
    const list = toExceptions(a, { type: "generic" });
    expect(list).toHaveLength(2);
    valid(list);
  });

  test("an error in a group two times is added one time", () => {
    const shared = new Error("shared");
    const list = toExceptions(new AggregateError([shared, shared], "group", { cause: shared }), {
      type: "generic",
    });
    expect(links(list)).toEqual([
      ["group", undefined, undefined],
      ["shared", "errors[0]", 0],
    ]);
    valid(list);
  });

  test("the chain stops at 10", () => {
    let error = new Error("0");
    for (let n = 1; n < 15; n++) error = new Error(String(n), { cause: error });
    const list = toExceptions(error, { type: "generic" });
    expect(list).toHaveLength(10);
    valid(list);
  });

  test("a large group keeps the first 10 exceptions of the walk", () => {
    const members = Array.from({ length: 12 }, (_, n) => new Error(`member ${n}`));
    const list = toExceptions(new AggregateError(members, "group"), { type: "generic" });
    expect(list).toHaveLength(10);
    expect(list[9].mechanism?.source).toBe("errors[8]");
    valid(list);
  });

  test("a cause that is not an Error is a synthetic linked exception", () => {
    const list = toExceptions(new Error("outer", { cause: { code: 42 } }), {
      type: "onerror",
      handled: false,
    });
    expect(list[1]).toEqual({
      type: "Error",
      message: 'Non-Error value: {"code":42}',
      mechanism: {
        type: "chained",
        source: "cause",
        exception_id: 1,
        parent_id: 0,
        synthetic: true,
      },
    });
    valid(list);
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

test.each([null, undefined])(
  "an error with the value %s is an event, not a fault of the SDK",
  (value) => {
    const [first, ...rest] = toExceptions(value, { type: "generic", handled: true });
    expect(first).toMatchObject({ type: "Error", message: `Non-Error value: ${value}` });
    expect(rest).toEqual([]);
  },
);

describe("an async function with no name", () => {
  test.each([
    ["https://shop.example/a.js", 3, 200],
    ["file:///home/me/app/sp%20ace/x.mjs", 5, 9],
    ["node:internal/modules/esm/loader", 639, 26],
  ])("at async %s", (file, line, column) => {
    expect(parseStack(`Error: x\n    at async ${file}:${line}:${column}`)).toEqual([
      { abs_path: file, file, line, column },
    ]);
  });
});

describe("an error with fields that throw", () => {
  test("the SDK sends the fields that it can read", () => {
    class ApiError extends Error {
      response?: { data: { message: string } };
      override get message(): string {
        return this.response!.data.message;
      }
    }
    const [first] = toExceptions(new ApiError(), { type: "generic" });
    // V8 reads the message for the stack, so there is no stack.
    expect(first).toMatchObject({ type: "Error", message: "[Unreadable]", frames: [] });
  });

  test.each(["name", "stack", "cause"])("the getter of %s", (field) => {
    const error = Object.defineProperty(new TypeError("kept"), field, {
      get() {
        throw new Error("no");
      },
    });
    const list = toExceptions(error, { type: "generic" });
    expect(list).toHaveLength(1);
    expect(list[0]!.message).toBe("kept");
  });

  test("a Proxy that throws in each trap", () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(toExceptions(proxy, { type: "generic" })[0]!.message).toMatch(/^Non-Error value: /);
  });
});

describe("an event or a response that is not an Error", () => {
  test("a response gives its status and its URL with no query string", () => {
    const response = Object.defineProperty(new Response("", { status: 503 }), "url", {
      value: "https://me:pw@api.example/cart?token=SECRET#x",
    });
    expect(toExceptions(response, { type: "generic" })).toMatchObject([
      { message: "Non-Error value: Response 503 https://api.example/cart" },
    ]);
  });

  test("an event gives its type and the URL of its target", () => {
    const target = Object.assign(new EventTarget(), { src: "https://cdn.example/a.js?v=1" });
    let caught: Event | undefined;
    target.addEventListener("error", (event) => {
      caught = event;
    });
    target.dispatchEvent(new Event("error"));
    const list = toExceptions(caught, { type: "onunhandledrejection", handled: false });
    expect(list).toHaveLength(1);
    expect(list[0]!.message).toBe("Non-Error value: Event error https://cdn.example/a.js");
  });

  test.each([
    ["ErrorEvent", "error"],
    ["PromiseRejectionEvent", "reason"],
  ])("the inner error of an %s is a linked error with its frames", (tag, source) => {
    const inner = new RangeError("the real error");
    const event = Object.assign(new Event("error"), { [source]: inner });
    Object.defineProperty(event, Symbol.toStringTag, { value: tag });
    const list = toExceptions(event, { type: "onunhandledrejection", handled: false });
    expect(list[0]!.message).toBe(`Non-Error value: ${tag} error`);
    expect(list[1]).toMatchObject({
      type: "RangeError",
      message: "the real error",
      mechanism: { type: "chained", source, parent_id: 0 },
    });
    expect(list[1]!.frames!.length).toBeGreaterThan(0);
    expect(exceptionTreeErrors({ exceptions: list })).toEqual([]);
  });
});

describe("SuppressedError", () => {
  const make = (error: unknown, suppressed: unknown): Error =>
    Object.assign(new Error(""), { name: "SuppressedError", error, suppressed });

  test("the two errors of a using block go out", () => {
    const first = new Error("the original fault", { cause: new Error("the cause") });
    const list = toExceptions(make(new Error("dispose failed"), first), { type: "generic" });
    expect(list.map(({ message, mechanism }) => [message, mechanism?.source])).toEqual([
      ["", undefined],
      ["dispose failed", "error"],
      ["the original fault", "suppressed"],
      ["the cause", "cause"],
    ]);
    expect(list.map(({ mechanism }) => mechanism?.parent_id)).toEqual([undefined, 0, 0, 2]);
  });

  test("a long chain and a circle stop at the limit", () => {
    let error = new Error("0");
    for (let n = 1; n < 50; n++) error = make(new Error(String(n)), error);
    expect(toExceptions(error, { type: "generic" })).toHaveLength(10);
    const circle = make(undefined, undefined);
    Object.assign(circle, { error: circle, suppressed: circle });
    expect(toExceptions(circle, { type: "generic" })).toHaveLength(1);
  });
});

describe("debugMeta", () => {
  const registry = globalThis as { __mothtrapDebugIds?: Record<string, string> };
  const site = "https://shop.example.com/build/assets";
  const id = (digit: number) => `${digit}5314830-023f-5cf1-a267-535f4e37bb17`;
  const image = (file: string, digit: number) => ({
    type: "sourcemap",
    code_file: `${site}/${file}`,
    debug_id: id(digit),
  });
  const thrown = (...files: string[]): ExceptionValue[] => [
    { frames: files.map((file) => ({ abs_path: `${site}/${file}` })) },
  ];
  afterEach(() => {
    delete registry.__mothtrapDebugIds;
  });

  test.each([
    [
      "V8",
      `Error\n    at ${site}/app.js:1:40`,
      `Error\n    at Object.<anonymous> (${site}/lazy.js?t=1:1:40)\n    at load (${site}/app.js:2:1)`,
    ],
    [
      "JavaScriptCore",
      `module code@${site}/app.js:1:40\nevaluate@[native code]\nmoduleEvaluation@[native code]`,
      `global code@${site}/lazy.js:1:40`,
    ],
    ["SpiderMonkey", `@${site}/app.js:1:40\n`, `@${site}/lazy.js:1:40\nload@${site}/app.js:2:1\n`],
  ])("reads the stacks of %s", (_, app, lazy) => {
    registry.__mothtrapDebugIds = { [app]: id(1), [lazy]: id(2) };
    expect(debugMeta(thrown("lazy.js", "app.js", "lazy.js"))).toEqual({
      images: [image("app.js", 1), image("lazy.js", 2)],
    });
  });

  test("sends only the files in the stacks of the event", () => {
    registry.__mothtrapDebugIds = {
      [`@${site}/app.js:1:40`]: id(1),
      [`@${site}/other.js:1:40`]: id(2),
      [`@${site}/cause.js:1:40`]: id(3),
    };
    expect(debugMeta([...thrown("app.js"), ...thrown("cause.js")])).toEqual({
      images: [image("app.js", 1), image("cause.js", 3)],
    });
    expect(debugMeta(thrown("no-id.js"))).toBeUndefined();
    expect(debugMeta(undefined)).toBeUndefined();
  });

  test("the first id of a file wins, and a stack with no file has no id", () => {
    registry.__mothtrapDebugIds = {
      Error: id(4),
      "[object Object]": id(5),
      [`@${site}/app.js:1:40`]: id(1),
      [`@${site}/app.js:9:9`]: id(2),
    };
    expect(debugMeta(thrown("app.js"))).toEqual({ images: [image("app.js", 1)] });
  });

  test("reads each stack one time, and only when an event has frames", () => {
    const reads: string[] = [];
    const pathOf = vi.spyOn(runtime, "pathOf").mockImplementation((path) => {
      reads.push(path);
      return path;
    });
    registry.__mothtrapDebugIds = {
      [`@${site}/once-a.js:1:40`]: id(1),
      [`@${site}/once-b.js:1:40`]: id(2),
    };
    expect(debugMeta([{ frames: [] }, {}])).toBeUndefined();
    expect(reads).toEqual([]);
    // The first file has the only frame, so the second stack is not necessary.
    debugMeta(thrown("once-a.js"));
    expect(reads).toEqual([`${site}/once-a.js`]);
    debugMeta(thrown("once-a.js", "once-b.js"));
    debugMeta(thrown("once-b.js"));
    expect(reads).toEqual([`${site}/once-a.js`, `${site}/once-b.js`]);
    pathOf.mockRestore();
  });

  test("takes only a UUID from the registry", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    const values = [
      1n,
      loop,
      "x".repeat(2_000_000),
      id(1).toUpperCase(),
      { toString: () => id(1) },
    ];
    for (const value of values) {
      registry.__mothtrapDebugIds = {
        [`@${site}/app.js:1:40`]: value as string,
        [`@${site}/app.js:1:90`]: id(2),
      };
      expect(debugMeta(thrown("app.js"))).toEqual({ images: [image("app.js", 2)] });
    }
  });

  test("sends 100 ids at most", () => {
    const files = Array.from({ length: 120 }, (_, index) => `chunk-${index}.js`);
    registry.__mothtrapDebugIds = Object.fromEntries(
      files.map((file) => [`@${site}/${file}:1:40`, id(1)]),
    );
    expect(debugMeta(thrown(...files))?.images).toHaveLength(100);
  });
});
