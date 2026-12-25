// These tests send real batches to the reference ingest server of the pinned
// mothtrap-protocol tag. The server is strict: it refuses an event that does
// not match the schema.
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { NodeClient } from "../src/client";
import { KEYS, referenceServer, thrown } from "./helpers";

const reference = referenceServer();
beforeAll(() => reference.start());
afterAll(() => reference.stop());
beforeEach(() => reference.control("reset", {}));

function client(options: Record<string, unknown> = {}) {
  return new NodeClient({
    url: reference.url,
    key: KEYS.server,
    globalHandlers: false,
    ...options,
  });
}

describe("the reference server", () => {
  test("it accepts the Node events with no schema error", async () => {
    const c = client({ release: "shop@1", requestBody: "always", sendUserIp: true });
    await c.withRequest(
      {
        method: "post",
        url: "/checkout?step=2",
        headers: {
          host: "shop.test",
          "content-type": "application/json",
          traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
        },
        socket: { remoteAddress: "10.0.0.7" },
        body: { order: 77, password: "secret" },
      },
      async () => {
        c.setUser({ id: 42 });
        c.addBreadcrumb({ message: "step", type: "user", category: "checkout" });
        c.captureException(new Error("outer", { cause: new TypeError("inner") }));
        c.captureMessage("Order {order} failed", "warning", { params: { order: 42 } });
        c.captureException("a string");
      },
    );
    expect(await c.flush(3000)).toBe(true);
    const requests = await reference.control("requests");
    expect(requests).toHaveLength(1);
    expect(requests[0].status).toBe(202);
    expect(requests[0].schema_errors).toBeUndefined();
    expect(requests[0].key_source).toBe("header");
    expect(requests[0].headers["mothtrap-protocol"]).toBe("1.3");
    expect(requests[0].response.accepted).toBe(3);
    const events = await reference.control("events");
    expect(events[0].data).toMatchObject({
      platform: "node",
      user: { id: "42", ip_address: "10.0.0.7" },
      request: {
        method: "POST",
        url: "http://shop.test/checkout",
        query: { step: "2" },
        body: { order: 77, password: "[Filtered]" },
      },
      trace: { trace_id: "0af7651916cd43dd8448eb211c80319c" },
    });
  });

  test("it accepts the exception tree of protocol 1.3", async () => {
    const c = client();
    c.captureException(
      new AggregateError([new Error("first", { cause: new Error("root") }), "second"], "group", {
        cause: new TypeError("group cause"),
      }),
    );
    expect(await c.flush(3000)).toBe(true);
    const [request] = await reference.control("requests");
    expect(request.status).toBe(202);
    expect(request.schema_errors).toBeUndefined();
    const [event] = await reference.control("events");
    expect(
      event.data.exceptions.map((e: { mechanism: Record<string, unknown> }) => [
        e.mechanism.source,
        e.mechanism.exception_id,
        e.mechanism.parent_id,
      ]),
    ).toEqual([
      [undefined, 0, undefined],
      ["errors[0]", 1, 0],
      ["cause", 2, 1],
      ["errors[1]", 3, 0],
      ["cause", 4, 0],
    ]);
    expect(event.data.exceptions[0].mechanism.is_exception_group).toBe(true);
    expect(event.data.exceptions[3].mechanism.synthetic).toBe(true);
  });

  test("a body larger than 1 KiB goes with gzip and the server reads it", async () => {
    const c = client();
    c.captureException(thrown("x".repeat(2000)));
    expect(await c.flush(3000)).toBe(true);
    const [request] = await reference.control("requests");
    expect(request.headers["content-encoding"]).toBe("gzip");
    expect(request.status).toBe(202);
  });

  test("a disabled key turns the client off after one request", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const c = client({ key: KEYS.disabledServer });
    c.captureMessage("one");
    await c.flush(3000);
    c.captureMessage("two");
    await c.flush(500);
    const requests = await reference.control("requests");
    expect(requests).toHaveLength(1);
    expect(requests[0].response.error.code).toBe("key_disabled");
    expect(c.enabled).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
