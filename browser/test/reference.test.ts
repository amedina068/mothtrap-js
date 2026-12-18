// These tests send real batches to the reference ingest server of the pinned
// mothtrap-protocol tag. scripts/fetch-protocol.sh gets that tag.
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CONTROL_HEADERS,
  createReferenceServer,
} from "../../.mothtrap-protocol/contract/server/server.mjs";
import { Client } from "../src/client";
import { KEYS } from "./helpers";

// This file has its own server, because the other files run at the same time.
const reference = createReferenceServer();
let url = "";
beforeAll(async () => {
  url = await reference.listen();
});
afterAll(() => reference.close());
const control = async (path: string, body?: unknown) =>
  (
    await fetch(`${url}/__control/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: CONTROL_HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  ).json();

beforeEach(() => control("reset", {}));

function client(options: Record<string, unknown> = {}) {
  return new Client({
    url,
    key: KEYS.browser,
    globalHandlers: false,
    breadcrumbs: { console: false, fetch: false, xhr: false, navigation: false, clicks: false },
    ...options,
  });
}

describe("the reference server", () => {
  test("it accepts each event type with no schema error", async () => {
    const c = client({ release: "shop@1", environment: "test", sendUserIp: true });
    c.setUser({ id: 42 });
    c.addBreadcrumb({ message: "step", type: "user", category: "ui.click" });
    c.captureException(new Error("outer", { cause: new TypeError("inner") }));
    c.captureMessage("Order {order} failed", "warning", { params: { order: 42 } });
    c.captureException("a string");
    expect(await c.flush(2000)).toBe(true);
    const requests = await control("requests");
    expect(
      requests.map((r: { status: number; response: unknown }) => [r.status, r.response]),
    ).toHaveLength(1);
    expect(requests[0].status).toBe(202);
    expect(requests[0].schema_errors).toBeUndefined();
    expect(requests[0].key_source).toBe("query");
    expect(requests[0].response.accepted).toBe(3);
    const events = await control("events");
    expect(events.map((e: { data: { level: string } }) => e.data.level)).toEqual([
      "error",
      "warning",
      "error",
    ]);
  });

  test("a browser key with the old prefix rbp_ still works", async () => {
    const c = client({ key: KEYS.legacyBrowser });
    c.captureMessage("legacy");
    expect(await c.flush(2000)).toBe(true);
    const requests = await control("requests");
    expect(requests).toHaveLength(1);
    expect(requests[0].status).toBe(202);
    expect(c.enabled).toBe(true);
  });

  test("a disabled key turns the client off after one request", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const c = client({ key: KEYS.disabledBrowser });
    c.captureMessage("one");
    await c.flush(2000);
    c.captureMessage("two");
    await c.flush(2000);
    expect(await control("requests")).toHaveLength(1);
    expect(c.enabled).toBe(false);
  });

  test("the rate limit gives a partial take, then 429 stops the client", async () => {
    await control("config", { rateLimitPerMinute: 2 });
    const c = client();
    for (const n of [1, 2, 3]) c.captureMessage(`m${n}`);
    await c.flush(2000);
    c.captureMessage("m4");
    await c.flush(500);
    c.captureMessage("m5");
    await c.flush(500);
    const requests = await control("requests");
    expect(requests.map((r: { status: number }) => r.status)).toEqual([202, 429]);
    expect(requests[0].response.items.map((i: { status: string }) => i.status)).toEqual([
      "accepted",
      "accepted",
      "rejected",
    ]);
    expect(c.transport.dropped).toBe(1);
  });

  test("a retry after a lost answer keeps the id, so the server keeps one event", async () => {
    await control("faults", [{ dropResponse: true }]);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const c = client();
    c.captureMessage("once");
    await c.flush(5000);
    const events = await control("events");
    expect(events).toHaveLength(1);
    expect(events[0].duplicates).toBe(1);
  });
});
