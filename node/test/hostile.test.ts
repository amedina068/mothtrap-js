// A client of the app can choose a part of the message of an error. No text of a message
// becomes a frame, and the SDK opens no file because of a text.
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, win32 } from "node:path";
import vm from "node:vm";
import { describe, expect, test } from "vitest";
import { isSource } from "../src/frames";
import type { ExceptionValue, NodeOptions } from "../src/types";
import { here, makeClient } from "./helpers";

const root = mkdtempSync(join(tmpdir(), "mothtrap-hostile-"));
const SECRET = "TOPSECRETVALUE";
const file = (name: string, text = `const key = "${SECRET}";\nfoo bar baz;\n`) => {
  mkdirSync(join(root, name, ".."), { recursive: true });
  writeFileSync(join(root, name), text);
  return join(root, name);
};
const secret = file("config/secrets.js");
const env = file(".env");
const at = (path = secret) => `\n    at evil (${path}:1:1)`;

async function sent(error: unknown, options: Partial<NodeOptions> = {}): Promise<ExceptionValue[]> {
  const { client, sent } = makeClient({ projectRoot: root, ...options });
  client.captureException(error);
  await client.flush(1000);
  return sent[0]!.batch.items[0]!.data.exceptions!;
}

/** No frame comes from the text, and no source line of the file goes out. */
async function expectSafe(error: unknown): Promise<ExceptionValue[]> {
  const exceptions = await sent(error);
  for (const { frames = [] } of exceptions) {
    expect(frames.map((frame) => frame.function)).not.toContain("evil");
    expect(JSON.stringify(frames)).not.toContain(SECRET);
  }
  return exceptions;
}

const change = (error: Error, fields: object) => Object.assign(error, fields);
const later = (message: string, next: (old: string) => string) => {
  const error = new Error(message);
  // The test runner writes the stack at the first read. V8 writes it at the throw.
  expect(error.stack).toContain(message);
  error.message = next(error.message);
  return error;
};

describe("a message with the form of a frame", () => {
  const own = "hostile.test.ts";
  const messages: [string, () => unknown][] = [
    ["a frame", () => new Error(`Unknown user bob${at()}`)],
    ["a frame and more text", () => new Error(`bob${at()}\nis not known`)],
    ["the first line", () => new Error(`at evil (${secret}:1:1)`)],
    ["an empty first line", () => new Error(at())],
    ["a frame with no function", () => new Error(`x\n    at ${secret}:1:1`)],
    ["the form of SpiderMonkey", () => new Error(`x\nevil@${secret}:1:1`)],
    ["the form of SpiderMonkey in the first line", () => new Error(`evil@${secret}:1:1`)],
    ["a file URL", () => new Error(`x${at(`file://${secret}`)}`)],
    ["Windows line ends", () => new Error(`x\r${at()}\r\n`)],
    ["a false name and message", () => new Error(`Error: x${at()}\nError: x${at()}`)],
    ["the message two times", () => new Error(`Error: Error: x${at()}`)],
    ["a false code frame", () => new Error(`${secret}:1\nx\n^\n\nError: x${at()}`)],
    ["a class with a name", () => new (class Lost extends TypeError {})(`x${at()}`)],
    ["a new name", () => change(new Error(`x${at()}`), { name: "Lost" })],
    ["a name with a colon", () => change(new Error(`x${at()}`), { name: "Lost: again" })],
    ["a code of Node", () => change(new Error(`x${at()}`), { code: "ERR_X" })],
    ["a longer message before", () => later(`x${at()}`, (old) => `Failed: ${old}`)],
    ["a longer message after", () => later(`x${at()}`, (old) => `${old} (3 times)`)],
    ["a DOMException", () => new DOMException(`x${at()}`, "AbortError")],
    ["another realm", () => vm.runInNewContext("new Error(text)", { text: `x${at()}` })],
    [
      "a syntax error",
      () => {
        try {
          return new RegExp(`[a${at()}`);
        } catch (error) {
          return error;
        }
      },
    ],
  ];
  test.each(messages)("%s", async (_, make) => {
    const [exception] = await expectSafe(make());
    expect(JSON.stringify(exception!.frames)).toContain(own);
  });

  test("a text, a cause and the members of a group", async () => {
    await expectSafe(`x${at()}`);
    await expectSafe({ message: `x${at()}`, stack: `Error: x${at()}` });
    const cause = new Error(`x${at()}`);
    expect(await expectSafe(new Error("outer", { cause }))).toHaveLength(2);
    expect(await expectSafe(new AggregateError([cause, `x${at()}`], `y${at()}`))).toHaveLength(3);
  });

  test("with an unknown end of the message, no file is open", async () => {
    // The app made the message shorter or wrote the stack, so the text still has a frame.
    for (const error of [
      later(`bob${at()}`, () => "Unknown user"),
      later(`Unknown user bob${at()}`, (old) => `${old.slice(0, 12)}...`),
      later(`${secret}:1\nx\n^\n\nError: Failed${at()}`, () => "Failed"),
      later(`${secret}:1\nx\n^\n`.repeat(20_000), () => `Failed`),
      change(new Error("x"), { stack: `${"a:1\nx\n^\n".repeat(20_000)}${at()}` }),
      change(new Error("x"), { stack: `evil@${secret}:1:1` }),
      change(new Error("x"), { stack: `zz${at()}` }),
      change(new Error("x"), { stack: `Error: x\n    at a (/a.js:1:1)\nCaused by: y${at()}` }),
    ]) {
      const [exception] = await sent(error, { projectRoot: here });
      expect(exception!.frames!.length).toBeGreaterThan(0);
      expect(JSON.stringify(exception!.frames)).not.toContain("context");
    }
  });

  test("an object of JSON has no source lines, and an error of a library has them", async () => {
    const json = { name: "Error", message: "q", stack: `Error: q${at()}` };
    const parsed = JSON.parse(JSON.stringify(json));
    for (const error of [parsed, new Error("x", { cause: parsed })])
      for (const { frames = [] } of await sent(error))
        expect(JSON.stringify(frames)).not.toContain(SECRET);

    const broken = new Proxy(parsed, {
      getPrototypeOf: () => {
        throw new Error("trap");
      },
    });
    expect(JSON.stringify(await sent(new Error("x", { cause: broken })))).not.toContain(SECRET);

    class Plain {
      message = "x";
      stack = new Error("x").stack;
    }
    const literal = { message: "x" } as Error;
    Error.captureStackTrace(literal);
    const makers = [
      () => new Plain(),
      () => literal,
      () => new DOMException("x", "AbortError"),
      () =>
        vm.runInNewContext("(make) => make(Error)")((Other: ErrorConstructor) => new Other("x")),
    ];
    for (const make of makers) {
      const [exception] = await sent(make(), { projectRoot: here });
      expect(JSON.stringify(exception!.frames), String(make)).toContain("context");
    }
  });

  test("an app that removes the message leaves no frame that opens a file", async () => {
    const [exception] = await sent(later(`bad${at()}`, () => ""));
    expect(JSON.stringify(exception!.frames)).not.toContain(SECRET);
  });

  test("a stack of the app opens only a source file", async () => {
    for (const path of [env, "/etc/hostname", "/proc/self/environ", `file://${env}`]) {
      const [exception] = await sent(change(new Error("x"), { stack: `Error: x${at(path)}` }));
      expect(exception!.frames).toHaveLength(1);
      expect(exception!.frames![0]).not.toHaveProperty("context");
    }
  });
});

describe("the usual errors keep their source lines", () => {
  const usual: [string, () => unknown][] = [
    ["an error", () => new Error("x")],
    ["no message", () => new Error()],
    ["many lines", () => new Error("\nInvalid call:\n\n  x\n")],
    [
      "a class",
      () =>
        new (class NotFound extends Error {
          override name = "NotFound";
        })("x"),
    ],
    ["a message after the stack", () => change(new Error(), { message: "x" })],
    ["a DOMException with no message", () => new DOMException("", "AbortError")],
  ];
  test.each(usual)("%s", async (_, make) => {
    const [exception] = await sent(make(), { projectRoot: here });
    const mine = exception!.frames!.find((frame) => frame.file === "hostile.test.ts");
    expect(mine!.context?.line).toContain("new ");
  });

  test("a syntax error with the code frame of Node", async () => {
    const path = file("bad.cjs");
    let error: unknown;
    try {
      createRequire(join(root, "x.js"))(path);
    } catch (thrown) {
      error = thrown;
    }
    expect((error as Error).stack).toMatch(/^\/.*bad\.cjs:2\n/);
    const [exception] = await sent(error, { projectRoot: here });
    const mine = exception!.frames!.find((frame) => frame.abs_path?.includes("hostile.test"));
    expect(mine!.context?.line).toContain("createRequire");
  });
});

test("the SDK opens only a source file on the disk", () => {
  const yes = [
    "/app/a.js",
    "/app/a.mts",
    "/app/A.TSX",
    "/app/x.vue",
    "/lib/b.svelte",
    ...["output/server/a.mjs", "next/server/a.js", "svelte-kit/a.js", "build/a.js"].map(
      (path) => `/app/.${path}`,
    ),
  ];
  const no = [
    ...["/app/.env", "/app/key.pem", "/app/a.json", "/app/a.js.bak", "/app/js", "/app/.env.js"],
    ...["/app/.git/a.js", "/home/me/.ssh/a.js", "/proc/self/cwd/a.js"],
    ...["/dev/shm/a.js", "/net/host/a.js", "\\\\host\\share\\a.js", "//host/share/a.js"],
    ...["\\\\?\\UNC\\host\\a.js", "/app/.output/.env.js", "/app/.outputs/a.js", "/app/.build.js"],
    ...[".aws", ".git", ".config", ".ssh", "..."].map((name) => `/app/${name}/a.js`),
  ];
  expect(yes.filter((path) => !isSource(path, "/app"))).toEqual([]);
  expect(no.filter((path) => isSource(path, "/app"))).toEqual([]);
  for (const path of ["C:\\a\\b.ts", "C:\\a\\.output\\b.js", "D:\\b.js"])
    expect(isSource(path, "C:\\a", win32.relative), path).toBe(true);
  for (const path of ["C:\\a\\.b\\c.ts", "C:\\.b\\c.ts", "D:\\.b\\c.ts", "C:\\a\\.env.js"])
    expect(isSource(path, "C:\\a", win32.relative), path).toBe(false);
  expect(isSource("C:\\.app\\src\\a.js", "C:\\.app\\", win32.relative)).toBe(true);
  // The folder of the app can have a parent with a point, and a package can be next to it.
  for (const root of ["/home/me/.app/", "/home/me/.app/x/..", "/home/me/.app/api"])
    expect(isSource("/home/me/.app/src/a.js", root), root).toBe(true);
  expect(isSource("/home/me/.app/src/a.js", "/home/me/.app")).toBe(true);
  expect(isSource("/home/me/.app/.env.js", "/home/me/.app")).toBe(false);
});

test("the work grows with the length of the text, and not with its square", async () => {
  const time = (count: number) => {
    const { client } = makeClient({ contextLines: 0 });
    const texts = [
      `x${at("/a.js")}`.repeat(count),
      "\n".repeat(count),
      "a: ".repeat(count),
      "/a:1\nx\n^\n".repeat(count),
    ];
    const start = performance.now();
    for (let n = 0; n < 5; n++)
      for (const text of [...texts, `/a.js:1\n${text0(count)}`]) {
        client.captureException(new Error(text));
        client.captureException(later(text, (old) => `y${old.slice(1)}`));
      }
    return performance.now() - start;
  };
  const text0 = (count: number) => " ".repeat(count);
  time(1000);
  expect(time(16_000)).toBeLessThan(Math.max(150, 12 * time(4000)));
});

test("an app below a hidden folder has source lines with each form of projectRoot", async () => {
  const real = file(".releases/12/app.js", "exports.make = () => new Error('x');\n");
  const folder = join(real, "..");
  symlinkSync(folder, join(root, "current"));
  const { make } = createRequire(join(root, "x.js"))(real);
  const roots = [folder, `${folder}/`, `${folder}/a/..`, join(root, "current")];
  for (const projectRoot of [...roots, relative(process.cwd(), folder)]) {
    const [exception] = await sent(make(), { projectRoot });
    expect(exception!.frames![0]!.context?.line, projectRoot).toContain("exports.make");
  }
});
