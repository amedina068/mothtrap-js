import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, test } from "vitest";
import * as Mothtrap from "../src/index";
import type { NodeOptions } from "../src/types";
import { fakeFetch, KEYS, type Sent } from "./helpers";

type Req = IncomingMessage & { body?: unknown };
type Handler = (req: Req, res: ServerResponse, next: (error?: unknown) => void) => unknown;
type ErrorHandler = (
  error: unknown,
  req: Req,
  res: ServerResponse,
  next: (error?: unknown) => void,
) => unknown;

let server: Server | undefined;

afterEach(async () => {
  await Mothtrap.close(0);
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

function start(options: NodeOptions = {}): Sent[] {
  const { fetch, sent } = fakeFetch();
  Mothtrap.init({
    url: "https://errors.example.com",
    key: KEYS.server,
    fetch,
    globalHandlers: false,
    ...options,
  });
  return sent;
}

async function listen(listener: (req: Req, res: ServerResponse) => unknown): Promise<string> {
  server = createServer(listener as (req: IncomingMessage, res: ServerResponse) => void);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

/** A small model of Express: the middleware in order, then the error middleware. */
function expressLike(stack: Handler[], errors: ErrorHandler[]) {
  return (req: Req, res: ServerResponse) => {
    const fail = (error: unknown, index = 0) => {
      const handler = errors[index];
      if (!handler) {
        res.statusCode = 500;
        res.end("error");
        return;
      }
      handler(error, req, res, (next) => fail(next, index + 1));
    };
    const run = (index: number) => {
      const handler = stack[index];
      if (!handler) return;
      try {
        const result = handler(req, res, (error) => (error ? fail(error) : run(index + 1)));
        if (result instanceof Promise) result.catch(fail);
      } catch (error) {
        fail(error);
      }
    };
    run(0);
  };
}

const HEADERS = {
  Authorization: "Bearer secret-auth-token",
  Cookie: "session=session-secret-cookie",
  "X-Custom": "custom",
  Accept: "text/html",
  "User-Agent": "contract-test",
  "X-Forwarded-For": "203.0.113.9",
  traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
};

async function events(sent: Sent[]) {
  await Mothtrap.flush(2000);
  return sent.flatMap((request) => request.batch.items.map((item) => item.data));
}

describe("errorHandler and requestHandler", () => {
  test("the event has the request with the allow list, no cookies, no body and no query in the URL", async () => {
    const sent = start();
    const url = await listen(
      expressLike(
        [
          Mothtrap.requestHandler(),
          () => {
            throw new Error("route failed");
          },
        ],
        [Mothtrap.errorHandler()],
      ),
    );
    const response = await fetch(`${url}/checkout/77?token=abc&page=2&tag=a&tag=b#frag`, {
      headers: HEADERS,
    });
    expect(response.status).toBe(500);
    const [event] = await events(sent);
    expect(event!.exceptions![0]).toMatchObject({
      message: "route failed",
      mechanism: { type: "express.error_handler", handled: false },
    });
    expect(event!.request).toMatchObject({
      method: "GET",
      url: `${url}/checkout/77`,
      query: { token: "[Filtered]", page: "2", tag: ["a", "b"] },
      headers: {
        Accept: "text/html",
        "User-Agent": "contract-test",
        Host: url.replace("http://", ""),
      },
      body_omitted: "policy",
    });
    expect(Object.keys(event!.request!).sort()).toEqual([
      "body_omitted",
      "headers",
      "method",
      "query",
      "url",
    ]);
    // Node fetch adds Accept-Language and Connection. Only the allow list goes.
    for (const name of Object.keys(event!.request!.headers!)) {
      expect(["Accept", "Accept-Language", "User-Agent", "Host"]).toContain(name);
    }
    expect(event!.trace).toEqual({
      trace_id: "0af7651916cd43dd8448eb211c80319c",
      parent_span_id: "b7ad6b7169203331",
    });
    // The address of the connection. Any client can write X-Forwarded-For.
    expect(event!.user).toEqual({ ip_address: "127.0.0.1" });
    // The source lines of this file hold the secrets of HEADERS. The SDK
    // scrubs the bearer token there. The request data has none of them.
    expect(JSON.stringify(event!.request)).not.toMatch(
      /secret-auth-token|session-secret-cookie|203\.0\.113\.9/,
    );
    expect(JSON.stringify(sent)).not.toContain("secret-auth-token");
  });

  test("requestHeaders sends X-Forwarded-For, and sendUserIp: false sends no address", async () => {
    const sent = start({ sendUserIp: false, requestHeaders: ["X-Forwarded-For"] });
    const url = await listen(
      expressLike(
        [
          Mothtrap.requestHandler(),
          () => {
            throw new Error("with ip");
          },
        ],
        [Mothtrap.errorHandler()],
      ),
    );
    await fetch(`${url}/`, { headers: HEADERS });
    const [event] = await events(sent);
    expect(event).not.toHaveProperty("user");
    expect(event!.request!.headers!["X-Forwarded-For"]).toBe("203.0.113.9");
  });

  test("JSON in JSON at 24 levels does not grow in a message, in extra and in a body", async () => {
    const sent = start({ requestBody: "always" });
    let text = "password=hunter2";
    for (let level = 0; level < 24; level++)
      text = `["${text.replaceAll("\\", "\\u005c").replaceAll('"', "\\u0022")}"]`;
    const url = await listen(
      expressLike(
        [
          Mothtrap.requestHandler(),
          (req, _res, next) => {
            req.body = { text };
            next();
          },
          () => {
            Mothtrap.captureException(new Error(text), { extra: { text } });
            throw new Error("end");
          },
        ],
        [Mothtrap.errorHandler()],
      ),
    );
    const started = performance.now();
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    await Mothtrap.flush(1000);
    const events = JSON.stringify(sent);
    // After four levels, the rest of the text becomes [Filtered].
    expect(events).toContain("[Filtered]");
    expect(events).not.toContain("hunter2");
    expect(events.length).toBeLessThan(20 * text.length);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("requestBody: always sends a JSON body with the secrets filtered", async () => {
    const sent = start({ requestBody: "always", requestHeaders: ["X-Custom"] });
    const json: Handler = (req, _res, next) => {
      let text = "";
      req.on("data", (chunk) => {
        text += chunk;
      });
      req.on("end", () => {
        req.body = JSON.parse(text);
        next();
      });
    };
    const url = await listen(
      expressLike(
        [
          Mothtrap.requestHandler(),
          json,
          () => {
            throw new Error("with body");
          },
        ],
        [Mothtrap.errorHandler()],
      ),
    );
    await fetch(`${url}/login`, {
      method: "POST",
      headers: { ...HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "a@example.com", password: "hunter2-secret" }),
    });
    const [event] = await events(sent);
    expect(event!.request).toMatchObject({
      method: "POST",
      body: { email: "a@example.com", password: "[Filtered]" },
      headers: { "X-Custom": "custom", "Content-Type": "application/json" },
    });
    expect(event!.request!.body_omitted).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain("hunter2-secret");
  });

  test("an error with a 4xx status is not reported, and the next error middleware runs", async () => {
    const sent = start();
    let next = 0;
    const url = await listen(
      expressLike(
        [
          Mothtrap.requestHandler(),
          () => {
            throw Object.assign(new Error("not found"), { status: 404 });
          },
        ],
        [
          Mothtrap.errorHandler(),
          (_error, _req, res) => {
            next++;
            res.statusCode = 404;
            res.end();
          },
        ],
      ),
    );
    expect((await fetch(`${url}/missing`)).status).toBe(404);
    expect(next).toBe(1);
    expect(await events(sent)).toEqual([]);
  });

  test("errorHandler works with no requestHandler", async () => {
    const sent = start();
    const url = await listen(
      expressLike(
        [
          () => {
            throw new Error("no request handler");
          },
        ],
        [Mothtrap.errorHandler()],
      ),
    );
    await fetch(`${url}/plain`);
    const [event] = await events(sent);
    expect(event!.request!.url).toBe(`${url}/plain`);
  });

  test("two concurrent requests do not share breadcrumbs or the user", async () => {
    const sent = start();
    const route: Handler = async (req) => {
      const name = req.url!.slice(1);
      Mothtrap.setUser({ id: name });
      Mothtrap.addBreadcrumb({ message: `${name} start` });
      await sleep(name === "a" ? 20 : 5);
      Mothtrap.addBreadcrumb({ message: `${name} end` });
      throw new Error(`${name} failed`);
    };
    const url = await listen(
      expressLike([Mothtrap.requestHandler(), route], [Mothtrap.errorHandler()]),
    );
    await Promise.all([fetch(`${url}/a`), fetch(`${url}/b`)]);
    const all = await events(sent);
    expect(all).toHaveLength(2);
    for (const event of all) {
      const name = event.user!.id as string;
      expect(event.exceptions![0]!.message).toBe(`${name} failed`);
      expect(event.breadcrumbs!.map((crumb) => crumb.message)).toEqual([
        `${name} start`,
        `${name} end`,
      ]);
    }
  });
});

describe("wrapRequestHandler", () => {
  test("the handler runs in a scope with the request", async () => {
    const sent = start();
    const url = await listen(
      Mothtrap.wrapRequestHandler((_req, res) => {
        Mothtrap.captureMessage("inside the handler");
        res.end("ok");
      }),
    );
    await fetch(`${url}/orders?id=7`, { headers: HEADERS });
    const [event] = await events(sent);
    expect(event!.request).toMatchObject({
      method: "GET",
      url: `${url}/orders`,
      query: { id: "7" },
    });
  });

  test("a thrown error is reported one time and thrown again", async () => {
    const sent = start();
    const error = new Error("sync failure");
    const wrapped = Mothtrap.wrapRequestHandler(() => {
      throw error;
    });
    const req = { method: "GET", url: "/x", headers: { host: "app.test" } } as unknown as Req;
    expect(() => wrapped(req, {} as ServerResponse)).toThrow(error);
    expect(Mothtrap.captureException(error)).toBeUndefined();
    const [event] = await events(sent);
    expect(event!.exceptions![0]!.mechanism).toEqual({
      type: "http.request_handler",
      handled: false,
    });
    expect(event!.request!.url).toBe("http://app.test/x");
  });

  test("a rejected promise is reported and stays rejected", async () => {
    const sent = start();
    const wrapped = Mothtrap.wrapRequestHandler(async () => {
      await sleep(1);
      throw new Error("async failure");
    });
    const req = { method: "POST", url: "/y", headers: {} } as unknown as Req;
    await expect(wrapped(req, {} as ServerResponse)).rejects.toThrow("async failure");
    const [event] = await events(sent);
    expect(event!.request).toMatchObject({ method: "POST", url: "http://localhost/y" });
  });

  test("with no client, the wrapper calls the handler", () => {
    const wrapped = Mothtrap.wrapRequestHandler(() => "result");
    expect(wrapped({ headers: {} } as Req, {} as ServerResponse)).toBe("result");
  });
});
