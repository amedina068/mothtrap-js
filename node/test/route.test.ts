import { channel } from "node:diagnostics_channel";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import * as Mothtrap from "../src/index";
import { type RequestLike, routeName } from "../src/request";
import { fakeFetch, KEYS } from "./helpers";

let server: Server | undefined;

afterEach(async () => {
  await Mothtrap.close(0);
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

/** Serves one GET request with this handler, and returns the events. */
async function serve(path: string, handler: (req: IncomingMessage & RequestLike) => void) {
  const { fetch: send, sent } = fakeFetch();
  Mothtrap.init({
    url: "https://errors.example.com",
    key: KEYS.server,
    fetch: send,
    globalHandlers: false,
  });
  server = createServer(
    Mothtrap.wrapRequestHandler((req: IncomingMessage, res) => {
      handler(req as IncomingMessage & RequestLike);
      res.end("ok");
    }),
  );
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`)).text();
  await Mothtrap.flush(1000);
  return sent.flatMap((request) => request.batch.items.map((item) => item.data));
}

describe("the route of an Express request", () => {
  const request = (fields: Partial<RequestLike>): RequestLike => ({
    method: "GET",
    headers: {},
    ...fields,
  });

  test.each([
    ["a route of the app", { originalUrl: "/orders/7?a=1", route: { path: "/orders/:id" } }],
    ["a router", { originalUrl: "/orders/7", baseUrl: "/orders", route: { path: "/:id" } }],
    ["a router that ended", { originalUrl: "/orders/7", baseUrl: "", route: { path: "/:id" } }],
  ])("%s", (_, fields) => {
    expect(routeName(request(fields))).toBe("GET /orders/:id");
  });

  test("the first path of a router, and of the app", () => {
    const route = { path: "/" };
    expect(routeName(request({ originalUrl: "/orders", baseUrl: "/orders", route }))).toBe(
      "GET /orders",
    );
    expect(routeName(request({ originalUrl: "/orders/", route }))).toBe("GET /orders");
    expect(routeName(request({ originalUrl: "/", route }))).toBe("GET /");
  });

  test("a pattern of the path stays, and a regular expression gives no name", () => {
    const originalUrl = "/files/a/b/c";
    expect(routeName(request({ originalUrl, route: { path: "/files/*rest" } }))).toBe(
      "GET /files/*rest",
    );
    expect(routeName(request({ originalUrl, route: { path: /files/ } }))).toBeUndefined();
    expect(routeName(request({ originalUrl }))).toBeUndefined();
  });

  test("the event has the route, and setTransaction wins", async () => {
    const [first, second] = await serve("/orders/7", (req) => {
      req.route = { path: "/orders/:id" };
      Mothtrap.captureMessage("one");
      Mothtrap.setTransaction("my name");
      Mothtrap.captureMessage("two");
    });
    expect(first!.transaction).toBe("GET /orders/:id");
    expect(second!.transaction).toBe("my name");
  });
});

test("the event has the route of the Fastify channel, also in withScope", async () => {
  const events = await serve("/orders/7", (raw) => {
    channel("tracing:fastify.request.handler:start").publish({
      request: { raw, method: "GET" },
      route: { url: "/orders/:id", method: "GET" },
    });
    Mothtrap.captureMessage("one");
    Mothtrap.withScope(() => Mothtrap.captureMessage("two"));
  });
  expect(events.map((event) => event.transaction)).toEqual(["GET /orders/:id", "GET /orders/:id"]);
});

test("a message with another form on the channel does not hurt the process", async () => {
  const events = await serve("/", () => {
    channel("tracing:fastify.request.handler:start").publish({});
    Mothtrap.captureMessage("one");
  });
  expect(events[0]!.transaction).toBeUndefined();
});
