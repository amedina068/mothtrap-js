// The SDK listens to diagnostics channels. A library can take another path when
// a channel has a listener. So these tests compare each server with the SDK and
// with no SDK.
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { createServer, get } from "node:http";
import { connect, createServer as createServer2, type ServerHttp2Stream } from "node:http2";
import { createRequire } from "node:module";
import { type AddressInfo, connect as connectTcp, createServer as createTcp } from "node:net";
import { afterEach, expect, test } from "vitest";
import * as Mothtrap from "../src/index";
import { fakeFetch, KEYS } from "./helpers";

const require = createRequire(import.meta.url);

afterEach(async () => {
  await Mothtrap.close(0);
});

function start() {
  const { fetch: send, sent } = fakeFetch();
  Mothtrap.init({
    url: "https://errors.example.com",
    key: KEYS.server,
    fetch: send,
    globalHandlers: false,
  });
  return sent;
}

/** Runs the server with no SDK, then with the SDK, and returns the two results. */
async function compare<T>(run: () => Promise<T>): Promise<[T, T]> {
  const without = await run();
  start();
  return [without, await run()];
}

const ask = (port: number, path: string) =>
  new Promise<string>((resolve, reject) => {
    get({ port, path, host: "127.0.0.1", agent: false }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve(`${path} ${res.statusCode} ${body}`));
    }).on("error", reject);
  });

test("the SDK listens to no channel of a framework", () => {
  start();
  for (const name of ["request.handler:start", "request.handler:error"]) {
    expect(channel(`tracing:fastify.${name}`).hasSubscribers).toBe(false);
  }
  expect(channel("fastify.initialization").hasSubscribers).toBe(false);
});

test("Fastify with its own error handler gives the same answers", async () => {
  const [without, withSdk] = await compare(async () => {
    const app = require("fastify")();
    app.setErrorHandler((_error: unknown, _request: unknown, reply: any) => {
      reply.send({ status: reply.statusCode });
    });
    app.addHook("preHandler", async (request: any) => {
      if (request.query.pre) throw new Error("pre");
    });
    const fail = (error: Error) => {
      throw error;
    };
    app.get("/async", async () => fail(new Error("async")));
    app.get("/sync", () => fail(new Error("sync")));
    app.get("/404", async () => fail(Object.assign(new Error("no"), { statusCode: 404 })));
    app.get("/ok", async () => "ok");
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address();
    const answers: string[] = [];
    for (const path of ["/async", "/sync", "/404", "/ok", "/ok?pre=1", "/none"]) {
      answers.push(await ask(port, path));
    }
    await app.close();
    return answers;
  });
  expect(withSdk).toEqual(without);
});

test("the hook of the README names a Fastify request", async () => {
  const sent = start();
  const app = require("fastify")();
  app.addHook("onRequest", async (request: any) => {
    const { url } = request.routeOptions;
    if (url) Mothtrap.setTransaction(`${request.method} ${url}`);
  });
  app.addHook("onError", async (_request: unknown, _reply: unknown, error: any) => {
    if (!(error.statusCode < 500)) Mothtrap.captureException(error);
  });
  app.register(
    async (part: any) => {
      part.get("/orders/:id", async () => {
        throw new Error("order");
      });
    },
    { prefix: "/api" },
  );
  const { createServer: create } = await import("node:http");
  await app.ready();
  // The wrapper gives a scope on each version of Node.
  const server = create(Mothtrap.wrapRequestHandler((req, res) => app.routing(req, res)));
  await once(server.listen(0, "127.0.0.1"), "listening");
  await ask((server.address() as AddressInfo).port, "/api/orders/7");
  await Mothtrap.flush(1000);
  server.close();
  await app.close();
  const events = sent.flatMap((request) => request.batch.items.map((item) => item.data));
  expect(events.map((event) => event.transaction)).toEqual(["GET /api/orders/:id"]);
});

test.each(["express", "express4"])("%s gives the same answers", async (name) => {
  const [without, withSdk] = await compare(async () => {
    const express = require(name);
    const app = express();
    app.get("/ok", (_req: unknown, res: any) => res.send("ok"));
    app.get("/sync", () => {
      throw new Error("sync");
    });
    app.use((error: Error, _req: unknown, res: any, _next: unknown) => {
      res.send(`${error.message} ${res.statusCode}`);
    });
    const server = createServer(app);
    await once(server.listen(0, "127.0.0.1"), "listening");
    const { port } = server.address() as AddressInfo;
    const answers = [await ask(port, "/ok"), await ask(port, "/sync"), await ask(port, "/none")];
    server.close();
    return answers;
  });
  expect(withSdk).toEqual(without);
});

test("node:http and node:net servers give the same events in the same order", async () => {
  const [without, withSdk] = await compare(async () => {
    const log: string[] = [];
    const server = createServer((req, res) => {
      log.push(`request ${req.url}`);
      res.end("ok");
    });
    for (const name of ["listening", "connection", "upgrade", "clientError", "close"]) {
      server.on(name, (_first: unknown, socket: any) => {
        log.push(name);
        if (name === "upgrade" || name === "clientError") socket.end("HTTP/1.1 400 Bad\r\n\r\n");
      });
    }
    server.listen(0, "127.0.0.1", () => log.push("callback"));
    log.push("after listen");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    log.push(await ask(port, "/a"));
    for (const text of [
      "GET / HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n",
      "bad\r\n\r\n",
    ]) {
      const socket = connectTcp(port, "127.0.0.1");
      let answer = "";
      socket.on("data", (chunk) => (answer += chunk)).write(text);
      await once(socket, "close");
      log.push(answer);
    }
    // The port is not free.
    const second = createTcp().listen(port, "127.0.0.1");
    const [error] = await once(second, "error");
    log.push(error.code, String(second.listening));
    server.close();
    await once(server, "close");
    return log;
  });
  expect(withSdk).toEqual(without);
  expect(without).toContain("EADDRINUSE");
});

test("a node:http2 server gives the same answers", async () => {
  const [without, withSdk] = await compare(async () => {
    const log: string[] = [];
    const server = createServer2();
    server.on("stream", (stream: ServerHttp2Stream, headers) => {
      log.push(`stream ${headers[":path"]}`);
      stream.respond({ ":status": headers[":path"] === "/a" ? 200 : 500 });
      stream.end("body");
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    const client = connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    for (const path of ["/a", "/b"]) {
      const stream = client.request({ ":path": path });
      const [headers] = await once(stream, "response");
      let body = "";
      stream.on("data", (chunk) => (body += chunk));
      await once(stream, "end");
      log.push(`${headers[":status"]} ${body}`);
    }
    client.close();
    server.close();
    return log;
  });
  expect(withSdk).toEqual(without);
});
