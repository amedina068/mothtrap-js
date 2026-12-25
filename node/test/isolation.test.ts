// Each HTTP request has its own scope, with no code of the developer.

import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import cluster from "node:cluster";
import { channel } from "node:diagnostics_channel";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import {
  connect as connectHttp2,
  createServer as createHttp2,
  type Http2Server,
  type Http2ServerRequest,
  type Http2ServerResponse,
  type OutgoingHttpHeaders,
  type ServerHttp2Stream,
} from "node:http2";
import { createServer as createTls } from "node:https";
import { type AddressInfo, connect, createServer as createTcp, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { connect as connectTls } from "node:tls";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Mothtrap from "../src/index";
import type { RequestLike } from "../src/request";
import { findServer } from "../src/server";
import type { MothtrapEvent, NodeOptions } from "../src/types";
import { fakeFetch, KEYS, type Sent } from "./helpers";

// The automatic scope of each version of Node. fault.test.ts has the versions with the fault.
vi.mock("../src/fault", () => ({ NO_SCOPE: undefined, BLIND: false }));

const closers: (() => unknown)[] = [];
afterEach(async () => {
  await Mothtrap.close(0);
  for (const close of closers.splice(0)) await close();
  vi.restoreAllMocks();
  await vi.waitFor(() => expect(findServer().serves).toBe(false));
});

function start(options: NodeOptions = {}): Sent[] {
  const { fetch, sent } = fakeFetch();
  Mothtrap.init({
    url: "https://errors.example.com",
    key: KEYS.server,
    fetch,
    globalHandlers: false,
    sendUserIp: false,
    ...options,
  });
  return sent;
}

async function port(server: Server | Http2Server | ReturnType<typeof createTcp>): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  closers.push(() => {
    server.close();
    (server as Server).closeAllConnections?.();
  });
  return (server.address() as AddressInfo).port;
}

/** The events by their message. */
async function events(sent: Sent[]): Promise<Record<string, MothtrapEvent>> {
  await Mothtrap.flush(2000);
  const all = sent.flatMap((request) => request.batch.items.map((item) => item.data));
  return Object.fromEntries(all.map((event) => [event.message!.formatted, event]));
}

const crumbs = (event: MothtrapEvent | undefined) => event?.breadcrumbs?.map((one) => one.message);

/** Sends raw text, and waits until the answer has this count of heads. */
async function talk(socket: Socket, parts: string[], answers: number): Promise<string> {
  let text = "";
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    text += chunk;
  });
  for (const part of parts) {
    socket.write(part);
    await sleep(20);
  }
  await vi.waitFor(() => expect(text.split("HTTP/1.1 ").length - 1).toBe(answers));
  return text;
}

/** /alice sets a user and waits. The other paths fail with no user. */
const app: RequestListener = async (req, res) => {
  const name = req.url!.slice(1);
  if (name.startsWith("alice")) {
    Mothtrap.setUser({ id: "alice" });
    Mothtrap.setTag("plan", "gold");
    Mothtrap.addBreadcrumb({ message: "alice pays" });
  }
  await sleep(10);
  Mothtrap.captureMessage(name);
  res.end(name);
};

function expectSeparate(all: Record<string, MothtrapEvent>, alice = "alice", other = "bob"): void {
  expect(all[alice]!.user).toEqual({ id: "alice" });
  expect(crumbs(all[alice])).toEqual(["alice pays"]);
  expect(all[alice]!.request!.url).toMatch(new RegExp(`/${alice}$`));
  expect(all[other]!.user).toBeUndefined();
  expect(all[other]!.tags).toBeUndefined();
  expect(all[other]!.breadcrumbs).toBeUndefined();
  expect(all[other]!.request!.url).toMatch(new RegExp(`/${other}$`));
}

const get = (path: string) => `GET /${path} HTTP/1.1\r\nHost: a\r\n\r\n`;

describe("node:http with no wrapper", () => {
  test("requests at the same time have separate scopes", async () => {
    const sent = start();
    const url = `http://127.0.0.1:${await port(createServer(app))}`;
    await Promise.all(["alice", "bob"].map((path) => fetch(`${url}/${path}`)));
    Mothtrap.captureMessage("global");
    const all = await events(sent);
    expectSeparate(all);
    expect(all.global!.user).toBeUndefined();
    expect(all.global!.breadcrumbs).toBeUndefined();
  });

  test("two requests on one socket have separate scopes, also in one packet", async () => {
    const sent = start();
    const server = await port(createServer(app));
    const socket = connect(server, "127.0.0.1");
    closers.push(() => socket.destroy());
    await talk(socket, [get("alice"), get("bob"), get("alice2") + get("bob2")], 4);
    const all = await events(sent);
    expectSeparate(all);
    expectSeparate(all, "alice2", "bob2");
  });

  test("init can run after the server starts, and a connection is open", async () => {
    const server = await port(createServer(app));
    const socket = connect(server, "127.0.0.1");
    closers.push(() => socket.destroy());
    await once(socket, "connect");
    await sleep(20);
    const sent = start();
    await talk(socket, [get("alice"), get("bob")], 2);
    expectSeparate(await events(sent));
  });

  test("a request copies the global scope of the start", async () => {
    const sent = start();
    Mothtrap.setTag("service", "api");
    Mothtrap.addBreadcrumb({ message: "startup" });
    const url = `http://127.0.0.1:${await port(createServer(app))}`;
    await fetch(`${url}/bob`);
    const { bob } = await events(sent);
    expect(bob!.tags).toEqual({ service: "api" });
    expect(crumbs(bob)).toEqual(["startup"]);
  });

  test("a body that comes later keeps the scope in the end listener", async () => {
    const sent = start();
    const server = await port(
      createServer((req, res) => {
        Mothtrap.setUser({ id: "alice" });
        req.resume();
        req.on("end", () => {
          Mothtrap.addBreadcrumb({ message: "body read" });
          Mothtrap.captureMessage("end");
          res.end();
        });
      }),
    );
    const socket = connect(server, "127.0.0.1");
    closers.push(() => socket.destroy());
    const head = "POST /post HTTP/1.1\r\nHost: a\r\nContent-Length: 4\r\n\r\n";
    await talk(socket, [head, "ab", "cd"], 1);
    const { end } = await events(sent);
    expect(end!.user).toEqual({ id: "alice" });
    expect(crumbs(end)).toEqual(["body read"]);
    expect(end!.request!.url).toBe("http://a/post");
  });

  test("the end of a body does not replace a scope that the app made", async () => {
    const sent = start();
    const server = await port(
      createServer(async (req, res) => {
        Mothtrap.setUser({ id: "alice" });
        // The body is here before the app reads it.
        await sleep(40);
        Mothtrap.withScope(() => {
          Mothtrap.setUser({ id: "nested" });
          req.resume();
          req.on("end", () => {
            Mothtrap.captureMessage("end");
            res.end();
          });
        });
      }),
    );
    const socket = connect(server, "127.0.0.1");
    closers.push(() => socket.destroy());
    await talk(socket, ["POST /a HTTP/1.1\r\nHost: a\r\nContent-Length: 2\r\n\r\nab"], 1);
    const { end } = await events(sent);
    expect(end!.user).toEqual({ id: "nested" });
  });

  test("a message with another form on the channel does not hurt the process", async () => {
    start();
    const thrown = vi.fn();
    process.once("uncaughtException", thrown);
    channel("http.server.request.start").publish({});
    await sleep(5);
    process.off("uncaughtException", thrown);
    expect(thrown).not.toHaveBeenCalled();
  });

  test("the app keeps its own AsyncLocalStorage context", async () => {
    start();
    const own = new AsyncLocalStorage<string>();
    const seen: (string | undefined)[] = [];
    const url = `http://127.0.0.1:${await port(
      createServer((_req, res) => {
        seen.push(own.getStore());
        own.run("inside", async () => {
          await sleep(1);
          seen.push(own.getStore());
          res.end();
        });
      }),
    )}`;
    await fetch(url);
    await fetch(url);
    expect(seen).toEqual([undefined, "inside", undefined, "inside"]);
  });

  test("the wrappers use the scope of the request, and make no second one", async () => {
    const sent = start();
    const middleware = Mothtrap.requestHandler();
    const url = `http://127.0.0.1:${await port(
      createServer((req, res) => {
        // A step before the middleware, for example the login.
        Mothtrap.setUser({ id: "alice" });
        middleware(
          req,
          res,
          Mothtrap.wrapRequestHandler(() => {
            Mothtrap.setTag("inner", "yes");
          }).bind(undefined, req, res),
        );
        Mothtrap.captureMessage("wrapped");
        res.end();
      }),
    )}`;
    await fetch(url);
    const { wrapped } = await events(sent);
    expect(wrapped!.user).toEqual({ id: "alice" });
    expect(wrapped!.tags).toEqual({ inner: "yes" });
  });

  test("close stops the isolation", async () => {
    start();
    const url = `http://127.0.0.1:${await port(createServer(app))}`;
    const client = Mothtrap.getClient()!;
    await Mothtrap.close(0);
    const fork = vi.spyOn(client, "currentRequest");
    let request: unknown;
    const again = `http://127.0.0.1:${await port(
      createServer((_req, res) => {
        request = client.currentRequest();
        res.end();
      }),
    )}`;
    await fetch(url);
    await fetch(again);
    expect(request).toBeUndefined();
    expect(fork).toHaveBeenCalledTimes(1);
  });
});

/** Reads a JSON body into req.body, as a framework does. */
const parsed = (run: RequestListener) =>
  Mothtrap.wrapRequestHandler((req: Parameters<RequestListener>[0], res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      Object.assign(req, { body: JSON.parse(String(Buffer.concat(chunks))) });
      run(req, res as never);
    });
  });

const post = (path: string, body: string) =>
  `POST /${path}?page=2 HTTP/1.1\r\nHost: a\r\nX-Shop: 7\r\nX-Other: 8\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`;

describe("the request after the response", () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;

  test("an idle connection does not hold the request and its body", async () => {
    start();
    const refs: WeakRef<object>[] = [];
    const server = await port(
      createServer(
        parsed((req, res) => {
          refs.push(new WeakRef(req), new WeakRef((req as RequestLike).body as object));
          // A timer that starts in a request keeps the scope of the request, and each copy of it.
          const timer = Mothtrap.withScope(() => setInterval(() => {}, 1000));
          closers.push(() => clearInterval(timer));
          res.end();
        }),
      ),
    );
    const socket = connect(server, "127.0.0.1");
    closers.push(() => socket.destroy());
    await talk(socket, [post("a", '{"cart":7}')], 1);
    await vi.waitFor(() => {
      collect();
      expect(refs.map((ref) => ref.deref())).toEqual([undefined, undefined]);
    });
    expect(socket.destroyed).toBe(false);
  });

  test.each([
    ["the response ends", true],
    ["the client stops the request", false],
  ])("after %s, an event has the request with no body", async (_name, answers) => {
    const sent = start({ requestBody: "always", requestHeaders: ["X-Shop"], sendUserIp: true });
    const closed = new EventEmitter();
    const server = await port(
      createServer(
        parsed((_req, res) => {
          Mothtrap.captureMessage("before");
          res.on("close", () => {
            Mothtrap.captureMessage("after");
            closed.emit("done");
          });
          if (answers) res.end();
          else socket.destroy();
        }),
      ),
    );
    const socket = connect(server, "127.0.0.1");
    closers.push(() => socket.destroy());
    const done = once(closed, "done");
    socket.on("error", () => {});
    socket.write(post("a", '{"cart":7}'));
    await done;
    const { before, after } = await events(sent);
    expect(before!.request!.body).toEqual({ cart: 7 });
    const { body: _body, ...rest } = before!.request!;
    expect(rest.headers).toMatchObject({ "X-Shop": "7" });
    expect(after!.request).toEqual({ ...rest, body_omitted: "not_read" });
    expect(after!.user).toEqual({ ip_address: "127.0.0.1" });
  });

  test("a call of a wrapper after the response does not hold the request again", async () => {
    start();
    let late: RequestLike | undefined;
    const closed = new EventEmitter();
    const server = await port(
      createServer((req, res) => {
        res.on("close", () => {
          Mothtrap.requestHandler()(req, res, () => {
            late = Mothtrap.getClient()!.currentRequest();
          });
          closed.emit("done");
        });
        res.end();
      }),
    );
    const done = once(closed, "done");
    await fetch(`http://127.0.0.1:${server}/a`);
    await done;
    expect(late).toMatchObject({ url: "/a" });
    expect(late).not.toHaveProperty("socket");
  });

  test("an error of the handler after the client stops has the body", async () => {
    const sent = start({ requestBody: "always" });
    const failed = new EventEmitter();
    const handler = Mothtrap.wrapRequestHandler(
      async (req: Parameters<RequestListener>[0], res: Parameters<RequestListener>[1]) => {
        Object.assign(req, { body: { cart: 7 } });
        socket.destroy();
        await once(res, "close");
        throw new Error("late");
      },
    );
    const server = await port(
      createServer((req, res) => {
        handler(req, res).catch(() => failed.emit("done"));
      }),
    );
    const socket = connect(server, "127.0.0.1");
    const done = once(failed, "done");
    socket.write(post("a", ""));
    await done;
    await Mothtrap.flush(2000);
    expect(sent[0]!.batch.items[0]!.data.request!.body).toEqual({ cart: 7 });
  });
});

describe("a connection pool with callbacks", () => {
  /** A pool with one socket. Each callback runs in the context of the request that opened it. */
  function pool(database: number) {
    let socket: Socket | undefined;
    const waiting: (() => void)[] = [];
    closers.push(() => socket?.destroy());
    return (callback: () => void) => {
      if (!socket) {
        socket = connect(database, "127.0.0.1");
        socket.on("data", (data) => {
          for (const _ of String(data)) waiting.shift()?.();
        });
      }
      waiting.push(callback);
      socket.write("q");
    };
  }

  async function serve(before: (req: RequestLike, res: unknown, next: () => void) => void) {
    const query = pool(await port(createTcp((socket) => void socket.pipe(socket))));
    const report = Mothtrap.errorHandler();
    const url = `http://127.0.0.1:${await port(
      createServer((req, res) => {
        const name = req.url!.slice(1);
        if (name !== "carol") Mothtrap.setUser({ id: name });
        query(() =>
          before(req, res, () => {
            Mothtrap.captureMessage(`${name} query`);
            report(new Error(name), req, res, () => res.end());
          }),
        );
      }),
    )}`;
    for (const name of ["alice", "bob", "carol"]) await fetch(`${url}/${name}`);
  }

  async function users(sent: Sent[]) {
    await Mothtrap.flush(2000);
    return Object.fromEntries(
      sent
        .flatMap((one) => one.batch.items.map((item) => item.data))
        .map((event) => [
          event.message?.formatted ?? event.exceptions![0]!.message,
          [event.user?.id, event.request!.url!.split("/").pop()],
        ]),
    );
  }

  test("errorHandler sends the user of its own request", async () => {
    const sent = start();
    await serve((_req, _res, next) => next());
    expect(await users(sent)).toMatchObject({
      alice: ["alice", "alice"],
      bob: ["bob", "bob"],
      carol: [undefined, "carol"],
    });
  });

  test("requestHandler gives the scope of its own request back", async () => {
    const sent = start();
    await serve(Mothtrap.requestHandler());
    expect(await users(sent)).toMatchObject({
      "alice query": ["alice", "alice"],
      "bob query": ["bob", "bob"],
      "carol query": [undefined, "carol"],
    });
  });

  test("a request with no scope of its own gets nothing of the current request", async () => {
    const sent = start();
    Mothtrap.setTag("service", "api");
    const other = { url: "/other", headers: {} };
    const url = `http://127.0.0.1:${await port(
      createServer((_req, res) => {
        Mothtrap.setUser({ id: "alice" });
        Mothtrap.errorHandler()(new Error("one"), other, res, () => {});
        Mothtrap.requestHandler()({ ...other }, undefined, () => Mothtrap.captureMessage("two"));
        res.end();
      }),
    )}`;
    await fetch(url);
    expect(await users(sent)).toEqual({ one: [undefined, "other"], two: [undefined, "other"] });
    expect(sent[0]!.batch.items[0]!.data.tags).toEqual({ service: "api" });
  });
});

test("the end of each response has the scope of its request, with pipelining", async () => {
  const sent = start();
  const server = await port(
    createServer((req, res) => {
      const name = req.url!.slice(1);
      Mothtrap.setUser({ id: name });
      for (const event of ["finish", "close"]) {
        res.on(event, () => Mothtrap.captureMessage(`${name} ${event}`));
      }
      setTimeout(() => res.end(name), name === "a" ? 30 : 0);
    }),
  );
  const socket = connect(server, "127.0.0.1");
  closers.push(() => socket.destroy());
  await talk(socket, [get("a") + get("b") + get("c")], 3);
  await sleep(20);
  const all = await events(sent);
  expect(Object.keys(all)).toHaveLength(6);
  for (const [name, event] of Object.entries(all)) {
    expect(event.user!.id, name).toBe(name[0]);
    expect(event.request!.url, name).toBe(`http://a/${name[0]}`);
  }
});

test("a field with the name stream on an HTTP/1 request does not mix two requests", async () => {
  const sent = start();
  const shared = {};
  const middleware = Mothtrap.requestHandler();
  const url = `http://127.0.0.1:${await port(
    createServer((req, res) => {
      Object.assign(req, { stream: req.url === "/text" ? "text" : shared });
      middleware(req, res, () => app(req, res));
    }),
  )}`;
  for (const path of ["alice", "bob", "text"]) await fetch(`${url}/${path}`);
  const all = await events(sent);
  expectSeparate(all);
  expectSeparate(all, "alice", "text");
});

describe("the listeners of the SDK", () => {
  type Marked = { _events: Record<string, { warned?: boolean }> };

  /** The count of listeners of the app that gives the MaxListenersExceededWarning. */
  function room(target: EventEmitter, name: string): number {
    const listener = () => {};
    let count = 0;
    while (count < 50 && !(target as unknown as Marked)._events[name]?.warned) {
      target.on(name, listener);
      count++;
    }
    for (let i = 0; i < count; i++) target.off(name, listener);
    return count;
  }

  async function rooms() {
    const found: Record<string, number> = {};
    const wrapped = Mothtrap.wrapRequestHandler(() => {});
    const measure = (kind: string, targets: Record<string, EventEmitter>) => {
      for (const [key, target] of Object.entries(targets)) {
        for (const name of ["end", "finish", "close"]) {
          found[`${kind} ${key} ${name}`] = room(target, name);
        }
      }
    };
    const url = `http://127.0.0.1:${await port(
      createServer((request, response) => {
        // The wrapper finds the scope, and adds nothing.
        wrapped(request, response);
        measure("http", { request, response });
        response.end();
      }),
    )}`;
    await fetch(url, { method: "POST", body: "a" });
    const http2 = createHttp2();
    http2.on("stream", (stream: ServerHttp2Stream) => {
      measure("http2", { stream });
      stream.respond();
      stream.end();
    });
    const session = connectHttp2(`http://127.0.0.1:${await port(http2)}`);
    closers.unshift(() => session.destroy());
    const stream = session.request({ ":method": "POST" });
    stream.end("a");
    await once(stream.resume(), "end");
    return found;
  }

  test("the app gets the warning of Node at the same count of listeners", async () => {
    const warned = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const alone = await rooms();
    // Node has listeners of its own on some of the events.
    expect(Object.values(alone).every((count) => count > 5 && count <= 11)).toBe(true);
    // The limit is for all the events of an object. So the events that the SDK
    // does not use have room for one more listener.
    const unused = ["http request finish", "http request close", "http response end"];
    const expected = (copies: number) =>
      Object.fromEntries(
        Object.entries(alone).map(([name, count]) => [
          name,
          count + (unused.includes(name) ? copies : 0),
        ]),
      );
    start();
    expect(await rooms()).toEqual(expected(1));
    // Another copy of the SDK in the same process.
    vi.resetModules();
    const other = await import("../src/index");
    const { fetch: sender } = fakeFetch();
    other.init({ url: "https://errors.example.com", key: KEYS.server, fetch: sender });
    closers.push(() => other.close(0));
    expect(await rooms()).toEqual(expected(2));
    expect(warned).toHaveBeenCalled();
  });

  test("a limit of 0 stays, so it is not a limit of 1", async () => {
    const before = EventEmitter.defaultMaxListeners;
    closers.push(() => {
      EventEmitter.defaultMaxListeners = before;
    });
    EventEmitter.defaultMaxListeners = 0;
    start();
    expect(Object.values(await rooms()).every((count) => count === 50)).toBe(true);
  });
});

describe("close", () => {
  test("it stops the AsyncLocalStorage, also with a request that is active", async () => {
    start();
    const client = Mothtrap.getClient() as unknown as { storage?: AsyncLocalStorage<unknown> };
    const started = new EventEmitter();
    const server = await port(
      createServer((req, res) => {
        started.emit("request", client.storage);
        req.resume().on("end", () => res.end());
      }),
    );
    const socket = connect(server, "127.0.0.1");
    closers.push(() => socket.destroy());
    const request = once(started, "request");
    socket.write("POST /a HTTP/1.1\r\nHost: a\r\nContent-Length: 2\r\n\r\na");
    const [storage] = (await request) as [AsyncLocalStorage<unknown>];
    const disable = vi.spyOn(storage, "disable");
    const enter = vi.spyOn(storage, "enterWith");
    await Mothtrap.close(0);
    await talk(socket, ["b"], 1);
    expect(disable).toHaveBeenCalledTimes(1);
    expect(enter).not.toHaveBeenCalled();
    expect(client.storage).toBeUndefined();
  });
});

describe("the search for a server", () => {
  test("a script does not read the handles for each breadcrumb", async () => {
    const sent = start();
    const list = vi.spyOn(process as unknown as { _getActiveHandles(): [] }, "_getActiveHandles");
    for (let i = 0; i < 1000; i++) Mothtrap.addBreadcrumb({ message: `${i}` });
    expect(list.mock.calls.length).toBeLessThan(3);
    Mothtrap.captureMessage("script");
    expect((await events(sent)).script!.breadcrumbs).toHaveLength(50);
  });

  test("the first connection makes the process a server at once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sent = start();
    // The SDK looks now, and finds nothing.
    Mothtrap.setUser(null);
    Mothtrap.addBreadcrumb({ message: "startup" });
    const server = createTcp();
    const socket = connect(await port(server), "127.0.0.1");
    closers.push(() => socket.destroy());
    await once(server, "connection");
    Mothtrap.setUser({ id: "alice" });
    Mothtrap.captureMessage("global");
    const { global } = await events(sent);
    expect(global!.user).toBeUndefined();
    expect(crumbs(global)).toEqual(["startup"]);
  });
});

describe("node:https and node:http2", () => {
  test("https requests on one socket have separate scopes", async () => {
    const sent = start();
    const { key, cert } = certificate();
    const server = await port(createTls({ key, cert }, app));
    const socket = connectTls({ port: server, host: "127.0.0.1", rejectUnauthorized: false });
    closers.push(() => socket.destroy());
    await once(socket, "secureConnect");
    await talk(socket, [get("alice"), get("bob")], 2);
    const all = await events(sent);
    expectSeparate(all);
    expect(all.bob!.request!.url).toBe("https://a/bob");
  });

  // The versions with the diagnostics channel of the http2 server.
  const [major, minor] = process.versions.node.split(".").map(Number) as [number, number];
  const auto = major > 24 || (major === 24 && minor >= 2) || (major === 22 && minor >= 17);

  test("http2 streams of one session have separate scopes, or the SDK keeps no user", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const sent = start();
    const all = await http2Events(sent, createHttp2(app as never));
    if (auto) {
      expectSeparate(all);
      expect(log).not.toHaveBeenCalled();
      return;
    }
    expect(all.bob!.user).toBeUndefined();
    expect(all.bob!.breadcrumbs).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain("withScope");
  });

  test("wrapRequestHandler uses the automatic scope of an http2 request", async () => {
    const sent = start({ requestBody: "always" });
    const handler = Mothtrap.wrapRequestHandler((req: Http2ServerRequest & { body?: unknown }) => {
      Mothtrap.setTag("inner", "yes");
      req.headers["content-type"] = "application/json";
      req.body = { cart: 7 };
    });
    const all = await http2Events(
      sent,
      createHttp2((req, res) => {
        if (auto) handler(req, res);
        Mothtrap.captureMessage(req.url.slice(1));
        res.end();
      }),
    );
    if (!auto) return;
    expect(all.bob!.tags).toEqual({ inner: "yes" });
    expect(all.bob!.request!.body).toEqual({ cart: 7 });
  });

  test("wrapRequestHandler isolates http2 on each version of Node", async () => {
    const sent = start();
    const handler = Mothtrap.wrapRequestHandler((req: Http2ServerRequest, res: never) => {
      if (req.url === "/alice") {
        Mothtrap.setUser({ id: "alice" });
        Mothtrap.addBreadcrumb({ message: "alice pays" });
      }
      // The body comes after the headers.
      req.resume();
      req.on("end", () => {
        Mothtrap.captureMessage(req.url.slice(1));
        (res as Http2ServerResponse).end();
      });
    });
    const all = await http2Events(sent, createHttp2(handler as never));
    expectSeparate(all);
    expect(all.bob!.request!.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/bob$/);
  });
});

describe("code with no scope in a server process", () => {
  test("a user and a breadcrumb do not go into the global scope, and one line tells it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const sent = start();
    const server = createTcp();
    const socket = connect(await port(server), "127.0.0.1");
    closers.push(() => socket.destroy());
    await once(server, "connection");
    Mothtrap.setUser({ id: "alice" });
    Mothtrap.addBreadcrumb({ message: "alice pays" });
    Mothtrap.setUser({ id: "bob" });
    Mothtrap.setExtra("card", 1);
    Mothtrap.setFingerprint(["bob"]);
    Mothtrap.setTransaction("message");
    Mothtrap.setTag("region", "mx");
    Mothtrap.captureMessage("global");
    const { global } = await events(sent);
    for (const key of ["user", "breadcrumbs", "extra", "fingerprint", "transaction"] as const) {
      expect(global![key], key).toBeUndefined();
    }
    expect(global!.tags).toEqual({ region: "mx" });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain("withScope");
  });

  test("a server on a Unix socket is a server after its first request", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sent = start();
    const folder = mkdtempSync(join(tmpdir(), "mothtrap-"));
    const path = join(folder, "app.sock");
    const server = createServer((_req, res) => void res.end());
    server.listen(path);
    await once(server, "listening");
    closers.push(() => {
      server.close();
      rmSync(folder, { recursive: true });
    });
    const socket = connect(path);
    closers.push(() => socket.destroy());
    await talk(socket, [get("a")], 1);
    Mothtrap.setUser({ id: "alice" });
    Mothtrap.captureMessage("global");
    expect((await events(sent)).global!.user).toBeUndefined();
  });

  test("a worker of a cluster is a server", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sent = start();
    const { isWorker } = cluster;
    closers.push(() => Object.assign(cluster, { isWorker }));
    Object.assign(cluster, { isWorker: true });
    Mothtrap.setUser({ id: "alice" });
    Mothtrap.captureMessage("global");
    expect((await events(sent)).global!.user).toBeUndefined();
  });

  test("a script keeps the user of the global scope", async () => {
    const sent = start();
    Mothtrap.setUser({ id: "alice" });
    Mothtrap.captureMessage("global");
    expect((await events(sent)).global!.user).toEqual({ id: "alice" });
  });

  test("withScope keeps them", async () => {
    const sent = start();
    await port(createTcp());
    Mothtrap.withScope(() => {
      Mothtrap.setUser({ id: "alice" });
      Mothtrap.addBreadcrumb({ message: "alice pays" });
      Mothtrap.captureMessage("job");
    });
    const { job } = await events(sent);
    expect(job!.user).toEqual({ id: "alice" });
    expect(crumbs(job)).toEqual(["alice pays"]);
  });

  test("the messages of a WebSocket do not have the user of a request", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sent = start();
    const server = createServer(app);
    const done = new EventEmitter();
    server.on("upgrade", (_req, socket) => {
      closers.push(() => socket.destroy());
      Mothtrap.captureMessage("upgrade");
      Mothtrap.setUser({ id: "carol" });
      socket.write("HTTP/1.1 101 X\r\nUpgrade: x\r\nConnection: upgrade\r\n\r\n");
      socket.on("data", () => {
        Mothtrap.captureMessage("message");
        done.emit("message");
      });
    });
    const socket = connect(await port(server), "127.0.0.1");
    closers.push(() => socket.destroy());
    const upgrade = "GET /ws HTTP/1.1\r\nHost: a\r\nConnection: upgrade\r\nUpgrade: x\r\n\r\n";
    await talk(socket, [get("alice"), upgrade], 2);
    socket.write("hello");
    await once(done, "message");
    const all = await events(sent);
    for (const name of ["upgrade", "message"]) {
      expect(all[name]!.user).toBeUndefined();
      expect(all[name]!.breadcrumbs).toBeUndefined();
    }
  });
});

async function http2Events(sent: Sent[], server: Http2Server) {
  const session = connectHttp2(`http://127.0.0.1:${await port(server)}`);
  closers.unshift(() => session.destroy());
  const ask = async (headers: OutgoingHttpHeaders) => {
    const stream = session.request({ ":method": "POST", ...headers });
    stream.resume();
    const end = once(stream, "end");
    await sleep(20);
    stream.end("body");
    await end;
  };
  await Promise.all([ask({ ":path": "/alice" }), ask({ ":path": "/bob" })]);
  return events(sent);
}

let pair: { key: Buffer; cert: Buffer } | undefined;
function certificate() {
  if (pair) return pair;
  const pem = execFileSync(
    "openssl",
    "req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout - -out - -days 2 -subj /CN=a".split(
      " ",
    ),
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  pair = { key: pem, cert: pem };
  return pair;
}
