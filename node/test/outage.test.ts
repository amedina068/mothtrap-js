// Mothtrap is down, slow or behind a broken proxy. Each test uses the real
// sender of the SDK and a real server on 127.0.0.1.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { type AddressInfo, createServer, type Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "tsdown";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { NodeClient } from "../src/client";
import { httpSend } from "../src/send";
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

  test("a connection that never opens ends after 1.5 seconds", async () => {
    vi.spyOn(Socket.prototype, "connect").mockImplementation(function (this: Socket) {
      Object.defineProperty(this, "connecting", { value: true });
      return this;
    });
    const started = performance.now();
    const send = httpSend("http://127.0.0.1:1/");
    const signal = AbortSignal.timeout(8000);
    await expect(send("x", {}, signal)).rejects.toMatchObject({ code: "ETIMEDOUT" });
    expect(performance.now() - started).toBeLessThan(5000);
    vi.restoreAllMocks();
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
  function run(name: string, url: string, body: string, options = "", env = {}) {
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
    return new Promise<{ code: number | null; ms: number; lines: string[] }>((resolve, reject) => {
      const child = spawn(process.execPath, [file], {
        env: { ...process.env, NODE_OPTIONS: "", ...env },
      });
      let stdout = "";
      let stderr = "";
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        const lines = stderr.split("\n").filter((line) => line.startsWith("[mothtrap]"));
        resolve({ code, ms: stdout ? JSON.parse(stdout).ms : Number.POSITIVE_INFINITY, lines });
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

  test("SIGTERM one second after the first error does not lose it, and stops the process as before", async () => {
    const server = await listen((socket) => socket.write(ACCEPTED));
    const body = [
      'Mothtrap.captureException(new Error("x"));',
      "setInterval(() => {}, 1000);",
      'setTimeout(() => process.kill(process.pid, "SIGTERM"), 1000);',
    ].join("\n");
    const result = await run("sigterm", server.url, body);
    // No exit code: the signal stopped the process, and the exit event did not run.
    expect(result.code).toBeNull();
    expect(result.ms).toBe(Number.POSITIVE_INFINITY);
    expect(server.requests).toBe(1);
  });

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

  const two = 'Mothtrap.captureMessage("one"); Mothtrap.captureMessage("two");';

  test("one line gives the count of the events that the process did not send", async () => {
    const hang = await listen(() => {});
    const down = await listen((socket) => socket.write(reply(503, "")));
    const good = await listen((socket) => socket.write(ACCEPTED));
    const crash = `${two} setImmediate(() => { throw new Error("x"); });`;
    const short = "shutdownTimeout: 1000";
    const [slow, crashed, refused, exited, sent] = await Promise.all([
      run("loss-slow", hang.url, two, short),
      run("loss-crash", down.url, crash),
      run("loss-refused", "http://127.0.0.1:1", two),
      run("loss-exit", good.url, `${two} process.exit(0);`),
      run("loss-none", good.url, two),
    ]);
    const start = (url: string) => `[mothtrap] ${url.slice(7)}: the process ended`;
    for (const [{ lines }, url, count, cause] of [
      [slow, hang.url, "2 events", "shutdownTimeout"],
      [crashed, down.url, "3 events", "503"],
      [refused, "http://127.0.0.1:1", "2 events", "ECONNREFUSED"],
      [exited, good.url, "2 events", "flush()"],
    ] as const) {
      expect(lines, cause).toHaveLength(1);
      expect(lines[0]).toContain(start(url));
      expect(lines[0]).toContain(count);
      expect(lines[0]).toContain(cause);
    }
    expect(sent.lines).toEqual([]);
  });

  test("the last line counts each lost event one time, also after a pause or a full queue", async () => {
    const down = await listen((socket) => socket.write(reply(522, "<html>")));
    const good = await listen((socket) => socket.write(ACCEPTED));
    const capture = (count: number) => 'Mothtrap.captureMessage("x");'.repeat(count);
    const [paused, both, full] = await Promise.all([
      run("lost-pause", down.url, `${capture(1)} await Mothtrap.flush(5000); ${capture(2)}`),
      run(
        "lost-twice",
        down.url,
        `${capture(1)} await Mothtrap.flush(5000); ${capture(2)} await Mothtrap.close(0); process.exit(0);`,
      ),
      run("lost-full", good.url, capture(5), "maxQueueSize: 2"),
    ]);
    // One line for the pause or the full queue, and one line at the end.
    expect(paused.lines).toHaveLength(2);
    expect(paused.lines[1]).toContain("the process ended and the SDK did not send 3 events");
    expect(paused.lines[1]).toContain("522");
    expect(both.lines).toHaveLength(2);
    expect(both.lines[1]).toContain("the client closed and the SDK did not send 3 events");
    expect(full.lines).toHaveLength(2);
    expect(full.lines[0]).toContain("the queue is full");
    expect(full.lines[1]).toContain("did not send 3 events");
    expect(full.lines[1]).toContain("the log lines before this one");
  });

  test("the last line says what occurred", async () => {
    const hang = await listen(() => {});
    const down = await listen((socket) => socket.write(reply(503, "", "retry-after: 60\r\n")));
    const body = "await Mothtrap.flush(200); process.exit(0);";
    const [silent, retry, loop] = await Promise.all([
      run("exit-silent", hang.url, `${two} ${body}`),
      run("exit-retry", down.url, `${two} await Mothtrap.flush(10_000); process.exit(0);`),
      run(
        "exit-loop",
        hang.url,
        'process.prependListener("beforeExit", () => { if (globalThis.n = (globalThis.n ?? 0) + 1, n < 9) { Mothtrap.captureMessage("again"); setTimeout(() => {}, 1); } });',
        "shutdownTimeout: 300, outagePause: 0",
      ),
    ]);
    expect(silent.lines).toEqual([expect.stringContaining("the server did not answer")]);
    expect(retry.lines).toEqual([expect.stringContaining("the server answered 503")]);
    for (const line of [...silent.lines, ...retry.lines]) expect(line).not.toContain("flush()");
    expect(loop.lines.length).toBeGreaterThan(1);
    expect(loop.lines.at(-1)).toContain("shutdownTimeout");
  });

  test("shutdownTimeout has a maximum of 2 seconds, and the app can wait longer with flush", async () => {
    const hang = await listen(() => {});
    const slow = await listen((socket) => setTimeout(() => socket.write(ACCEPTED), 3000));
    const option = "shutdownTimeout: 60_000";
    const [end, crash, flushed] = await Promise.all([
      run("limit-end", hang.url, two, option),
      run("limit-crash", hang.url, 'setImmediate(() => { throw new Error("x"); });', option),
      run(
        "limit-flush",
        slow.url,
        `${two} console.error("[mothtrap] test", await Mothtrap.flush(10_000));`,
      ),
    ]);
    expect(end.ms).toBeLessThan(LIMIT_MS);
    expect(crash.code).toBe(1);
    expect(crash.ms).toBeLessThan(LIMIT_MS);
    expect(flushed.lines).toEqual(["[mothtrap] test true"]);
    expect(flushed.ms).toBeGreaterThan(2900);
  });

  test("a closed client leaves no listener on the process", async () => {
    const hang = await listen(() => {});
    const good = await listen((socket) => socket.write(ACCEPTED));
    const count = 'process.listenerCount("beforeExit") + process.listenerCount("exit")';
    const body = (url: string, options = "") => `
      const before = ${count};
      for (let n = 0; n < 15; n++) {
        Mothtrap.init({ url: ${JSON.stringify(url)}, key: ${JSON.stringify(KEYS.server)}, ${options} });
        Mothtrap.captureMessage("x");
      }
      await Mothtrap.close(5000);
      while (${count} > before - 2) await new Promise((resolve) => setTimeout(resolve, 20));
      console.error("[mothtrap] test", ${count} - before);`;
    const env = { NODE_OPTIONS: "--trace-warnings --throw-deprecation" };
    const warn = 'process.on("warning", (w) => console.error("[mothtrap] warning", w.name));';
    const [healthy, silent] = await Promise.all([
      run("listeners-good", good.url, warn + body(good.url), "", env),
      run("listeners-hang", hang.url, warn + body(hang.url, "timeout: 500"), "", env),
    ]);
    expect(healthy.lines).toEqual(["[mothtrap] test -2"]);
    expect(silent.lines.filter((line) => line.includes("warning"))).toEqual([]);
    expect(silent.lines.at(-1)).toBe("[mothtrap] test -2");
  });

  /** Makes a certificate for 127.0.0.1. */
  function certificate(name: string) {
    const [key, cert] = [join(folder, `${name}-key.pem`), join(folder, `${name}-cert.pem`)];
    const command = "req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=127.0.0.1";
    execFileSync(
      "openssl",
      [
        ...command.split(" "),
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "ignore" },
    );
    return { cert, tls: { key: readFileSync(key), cert: readFileSync(cert) } };
  }

  // NODE_USE_ENV_PROXY exists from Node 24.
  test.skipIf(Number(process.versions.node.split(".")[0]) < 24)(
    "an HTTPS proxy that opens no good tunnel does not hold the process or a socket",
    async () => {
      const { cert, tls } = certificate("proxy");
      let received = 0;
      const target = createTlsServer(tls, (request, response) => {
        request.resume().on("end", () => {
          received++;
          setTimeout(() => {
            response.statusCode = 202;
            response.end('{"accepted":1,"rejected":0,"items":[]}');
          }, 3000);
        });
      });
      await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
      closers.push(() => target.close());
      const { port } = target.address() as AddressInfo;
      const silent = await listen(() => {});
      let most = 0;
      const probed = await listen(() => {
        most = Math.max(most, probed.open);
      });
      const mute = await listen((socket) => socket.write("HTTP/1.1 200 OK\r\n\r\n"));
      const refuses = await listen((socket) =>
        setTimeout(() => socket.write("HTTP/1.1 504 Gateway Timeout\r\n\r\n"), 1000),
      );
      const tunnel = await listen((socket) => {
        const out = new Socket().connect(port, "127.0.0.1", () => {
          socket.write("HTTP/1.1 200 OK\r\n\r\n");
          socket.pipe(out).pipe(socket);
        });
        out.on("error", () => socket.destroy());
      });
      const through = (name: string, proxy: string, body: string, options = "") =>
        run(name, `https://127.0.0.1:${port}`, body, options, {
          NODE_USE_ENV_PROXY: "1",
          HTTPS_PROXY: proxy,
          https_proxy: proxy,
          NO_PROXY: "",
          no_proxy: "",
          NODE_EXTRA_CA_CERTS: cert,
        });
      const now = 'Mothtrap.captureMessage("x"); void Mothtrap.flush(0);';
      const [dead, late, halfway, good, long, short] = await Promise.all([
        through("proxy-dead", silent.url, two),
        through("proxy-late", refuses.url, two),
        through("proxy-mute", mute.url, two),
        through("proxy-good", tunnel.url, `${two} await Mothtrap.flush(10_000);`),
        through("proxy-probes", probed.url, `${two} await Mothtrap.flush(6000); process.exit(0);`),
        through("proxy-short", silent.url, now, "shutdownTimeout: 0"),
      ]);
      for (const [result, cause] of [
        [dead, "ETIMEDOUT"],
        [late, "ERR_PROXY_TUNNEL"],
        [halfway, "ETIMEDOUT"],
      ] as const) {
        expect(result.code).toBe(0);
        expect(result.ms).toBeLessThan(LIMIT_MS);
        expect(result.lines).toEqual([expect.stringContaining(cause)]);
      }
      // The socket does not keep the process alive, also before the tunnel is open.
      expect(short.ms).toBeLessThan(1400);
      expect(good).toMatchObject({ code: 0, lines: [] });
      expect(good.ms).toBeGreaterThan(2900);
      expect(received).toBe(1);
      // Each retry closes its socket before the next one opens.
      expect(long.code).toBe(0);
      expect(probed.requests).toBeGreaterThan(1);
      expect(most).toBe(1);
    },
    30_000,
  );

  test("the SDK sends over TLS, and a TLS server that does not answer does not hold the process", async () => {
    const { cert, tls } = certificate("tls");
    let received = "";
    const server = createTlsServer(tls, (request, response) => {
      request.on("data", (chunk) => {
        received += chunk;
      });
      request.on("end", () => {
        response.statusCode = 202;
        response.end('{"accepted":1,"rejected":0,"items":[]}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => server.close());
    const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const mute = await listen(() => {});
    const [good, distrusted, silent] = await Promise.all([
      run("tls", url, two, "compress: false", { NODE_EXTRA_CA_CERTS: cert }),
      run("tls-distrusted", url, two),
      run("tls-silent", mute.url.replace("http:", "https:"), two),
    ]);
    expect(good).toMatchObject({ code: 0, lines: [] });
    expect(received.match(/"formatted"/g)).toHaveLength(2);
    expect(distrusted.lines).toHaveLength(1);
    expect(distrusted.lines[0]).toContain("DEPTH_ZERO_SELF_SIGNED_CERT");
    expect(silent.lines).toHaveLength(1);
    expect(silent.code).toBe(0);
    expect(silent.ms).toBeLessThan(LIMIT_MS);
  });

  test("after close, the process still waits for the answer to the last batch", async () => {
    const server = await listen((socket) => setTimeout(() => socket.write(ACCEPTED), 500));
    const body = 'Mothtrap.captureMessage("last"); void Mothtrap.close(0);';
    const result = await run("closed", server.url, body);
    expect(result).toMatchObject({ code: 0, lines: [] });
    expect(result.ms).toBeGreaterThan(400);
  });

  test("an app that captures in beforeExit before the SDK sends has a limit of time", async () => {
    const server = await listen((socket) => socket.write(ACCEPTED));
    const body =
      'process.prependListener("beforeExit", () => Mothtrap.captureMessage("again")); Mothtrap.captureMessage("x");';
    const result = await run("before-exit-first", server.url, body, "shutdownTimeout: 2000");
    expect(result.code).toBe(0);
    expect(server.requests).toBeGreaterThan(1);
    expect(result.ms).toBeLessThan(LIMIT_MS);
  });

  test("an app that captures in beforeExit ends", async () => {
    let received = "";
    const server = createHttpServer((request, response) => {
      request.on("data", (chunk) => {
        received += chunk;
      });
      request.on("end", () => {
        response.statusCode = 202;
        response.end('{"accepted":1,"rejected":0,"items":[]}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => server.close());
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const body =
      'process.on("beforeExit", () => Mothtrap.captureMessage("the end")); Mothtrap.captureMessage("x");';
    const result = await run("before-exit", url, body, "shutdownTimeout: 2000, compress: false");
    expect(result.code).toBe(0);
    expect(received).toContain('"formatted":"x"');
    expect(received).toContain('"formatted":"the end"');
    expect(result.ms).toBeLessThan(LIMIT_MS);
  });
});
