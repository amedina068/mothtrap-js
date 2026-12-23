// Mothtrap is down, slow or behind a broken proxy. Each test uses the real
// sender of the SDK and a real server on 127.0.0.1.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "tsdown";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { NodeClient } from "../src/client";
import type { NodeOptions } from "../src/types";
import { here, KEYS } from "./helpers";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

/** A server that runs the answer for each request. It counts the requests and the open sockets. */
async function listen(answer: (socket: Socket, count: number) => void) {
  const state = { url: "", requests: 0, open: 0 };
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    state.open++;
    let head = "";
    socket.on("error", () => {});
    socket.on("close", () => {
      state.open--;
      sockets.delete(socket);
    });
    socket.on("data", (chunk) => {
      if (head.includes("\r\n\r\n")) return;
      head += chunk.toString("latin1");
      if (head.includes("\r\n\r\n")) answer(socket, state.requests++);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const address = server.address();
  state.url = `http://127.0.0.1:${typeof address === "object" && address?.port}`;
  return state;
}

const reply = (status: number, body: string, headers = "") =>
  `HTTP/1.1 ${status} X\r\ncontent-length: ${Buffer.byteLength(body)}\r\n${headers}\r\n${body}`;
const ACCEPTED = reply(202, '{"accepted":1,"rejected":0,"items":[]}');
/** An answer with a body that does not end. */
const open = (status: number) => `HTTP/1.1 ${status} X\r\ncontent-type: text/html\r\n\r\n<html>`;

function makeClient(url: string, options: NodeOptions = {}) {
  return new NodeClient({ url, key: KEYS.server, globalHandlers: false, ...options });
}

describe("the sender of Node", () => {
  test("a good answer resolves, and the connection closes", async () => {
    const server = await listen((socket) => socket.write(ACCEPTED));
    const client = makeClient(server.url);
    client.captureMessage("x");
    expect(await client.flush(5000)).toBe(true);
    expect(client.transport.dropped).toBe(0);
    await vi.waitFor(() => expect(server.open).toBe(0));
  });

  test("an endless body stops at 64 KiB", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let sent = 0;
    const server = await listen((socket) => {
      socket.write(open(403));
      const chunk = Buffer.alloc(16 * 1024, "x");
      const more = () => {
        while (!socket.destroyed && socket.writableLength < 64 * 1024) {
          sent += chunk.length;
          socket.write(chunk);
        }
        if (!socket.destroyed) setTimeout(more, 1);
      };
      more();
    });
    const client = makeClient(server.url);
    client.captureMessage("x");
    expect(await client.flush(10_000)).toBe(true);
    expect(client.enabled).toBe(true);
    await vi.waitFor(() => expect(server.open).toBe(0));
    // The buffers of the two sockets hold some megabytes at most.
    expect(sent).toBeLessThan(20 * 1024 * 1024);
  });

  test("a body that stops in the middle ends at the time limit", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const server = await listen((socket) => socket.write(open(400)));
    const client = makeClient(server.url, { timeout: 200 });
    vi.spyOn(console, "error").mockImplementation(() => {});
    client.captureMessage("x");
    expect(await client.flush(10_000)).toBe(true);
    await vi.waitFor(() => expect(server.open).toBe(0));
  });

  test("the SDK follows no redirect", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const server = await listen((socket) => socket.write(reply(302, "", "location: /login\r\n")));
    const client = makeClient(server.url);
    client.captureMessage("x");
    await client.flush(5000);
    client.captureMessage("paused");
    await client.flush(5000);
    expect(server.requests).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test("a connection that breaks at each moment never throws into the app", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(Math, "random").mockReturnValue(0);
    const cuts = ["", "HTTP/1.1 20", "HTTP/1.1 202 X\r\n", open(202), "garbage\r\n\r\n"];
    cuts.push("HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: x\r\n\r\n");
    for (const cut of cuts) {
      const server = await listen((socket) => {
        socket.write(cut);
        setTimeout(() => socket.resetAndDestroy(), 5);
      });
      const client = makeClient(server.url);
      client.captureMessage("x");
      expect(await client.flush(5000), cut).toBe(true);
      expect(client.transport.paused, cut).toBe(true);
    }
  });

  test("the log line has the network error of Node", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(Math, "random").mockReturnValue(0);
    const server = await listen(() => {});
    closers.splice(0).forEach((close) => {
      close();
    });
    const client = makeClient(server.url);
    client.captureMessage("x");
    await client.flush(5000);
    expect(warn.mock.calls[0]![0]).toContain("the connection failed (ECONNREFUSED).");
  });
});

describe("the end of a process", () => {
  const folder = mkdtempSync(join(tmpdir(), "mothtrap-node-outage-"));
  let bundle = "";

  beforeAll(async () => {
    await build({
      config: false,
      entry: { sdk: join(here, "../src/index.ts") },
      outDir: folder,
      format: ["esm"],
      platform: "node",
      dts: false,
      clean: false,
      sourcemap: false,
      fixedExtension: false,
      logLevel: "warn",
    });
    bundle = pathToFileURL(join(folder, "sdk.js")).href;
  }, 60_000);
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  /** Runs a script. The time does not have the start of Node. */
  function run(name: string, url: string, body: string, options = "") {
    const file = join(folder, `${name}.mjs`);
    writeFileSync(
      file,
      [
        `import * as Mothtrap from ${JSON.stringify(bundle)};`,
        `Mothtrap.init({ url: ${JSON.stringify(url)}, key: ${JSON.stringify(KEYS.server)}, ${options} });`,
        "const started = performance.now();",
        'process.on("exit", () => console.log(JSON.stringify({ ms: performance.now() - started })));',
        body,
      ].join("\n"),
    );
    return new Promise<{ code: number | null; ms: number }>((resolve, reject) => {
      const child = spawn(process.execPath, [file], { env: { ...process.env, NODE_OPTIONS: "" } });
      let stdout = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, ms: stdout ? JSON.parse(stdout).ms : Number.POSITIVE_INFINITY });
      });
    });
  }

  // The time limits are wide: 2 seconds and the time of a slow computer.
  const LIMIT_MS = 3500;
  const answers: Record<string, (socket: Socket) => void> = {
    "gives no answer": () => {},
    "gives a body with no end": (socket) => socket.write(open(400)),
    "asks for a long wait": (socket) => socket.write(reply(503, "", "retry-after: 3600\r\n")),
  };
  for (const [name, answer] of Object.entries(answers)) {
    test(`a script and a crash end in about 2 seconds when the server ${name}`, async () => {
      const server = await listen(answer);
      const [end, crash] = await Promise.all([
        run(`end-${name}`, server.url, 'Mothtrap.captureException(new Error("x"));'),
        run(`crash-${name}`, server.url, 'setImmediate(() => { throw new Error("x"); });'),
      ]);
      expect(end.code).toBe(0);
      expect(end.ms).toBeLessThan(LIMIT_MS);
      expect(crash.code).toBe(1);
      expect(crash.ms).toBeLessThan(LIMIT_MS);
    });
  }

  test("a request in progress does not keep the process alive", async () => {
    const server = await listen(() => {});
    const body = 'Mothtrap.captureException(new Error("x")); void Mothtrap.flush(0);';
    const result = await run("in-progress", server.url, body, "shutdownTimeout: 0");
    expect(result.code).toBe(0);
    // With no unref, the end waits for the time limit of the request: 5 seconds.
    expect(result.ms).toBeLessThan(LIMIT_MS);
  });

  test("during a pause, a crash sends nothing and does not wait", async () => {
    const server = await listen((socket) => socket.write(reply(522, "<html>")));
    const body = [
      'Mothtrap.captureException(new Error("one"));',
      "await Mothtrap.flush(5000);",
      'setImmediate(() => { throw new Error("two"); });',
    ].join("\n");
    const result = await run("paused", server.url, body, "shutdownTimeout: 10_000");
    expect(result.code).toBe(1);
    expect(server.requests).toBe(1);
    expect(result.ms).toBeLessThan(LIMIT_MS);
  });

  test("an app that captures in beforeExit ends", async () => {
    const server = await listen((socket) => socket.write(ACCEPTED));
    const body =
      'process.on("beforeExit", () => Mothtrap.captureMessage("the end")); Mothtrap.captureMessage("x");';
    const result = await run("before-exit", server.url, body, "shutdownTimeout: 300");
    expect(result.code).toBe(0);
    expect(server.requests).toBeGreaterThan(1);
    expect(result.ms).toBeLessThan(LIMIT_MS);
  });
});
