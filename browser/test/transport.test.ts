import { afterEach, describe, expect, test, vi } from "vitest";
import { answerHeader, retryAfterSeconds } from "../src/transport";
import { makeClient } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
});

describe("the request", () => {
  test("it is a simple request: text/plain, the key in the query, no credentials", async () => {
    const { client, sent } = makeClient();
    client.captureMessage("x");
    await client.flush(1000);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(
      "https://errors.example.com/api/ingest/v1/batch?key=mtp_fedcba9876543210fedcba9876543210&protocol=1.3",
    );
    expect(sent[0].init).toMatchObject({
      method: "POST",
      credentials: "omit",
      mode: "cors",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
    });
    expect(Object.keys(sent[0].init.headers as object)).toEqual(["Content-Type"]);
  });

  test("a trailing slash in the url is removed", async () => {
    const { client, sent } = makeClient({ url: "https://errors.example.com/" });
    client.captureMessage("x");
    await client.flush(1000);
    expect(sent[0].url).toMatch(/^https:\/\/errors\.example\.com\/api\/ingest\/v1\/batch\?/);
  });

  test("compress sends gzip with the Content-Encoding header", async () => {
    const { client, sent } = makeClient({ compress: true });
    client.captureMessage("x");
    await client.flush(1000);
    expect((sent[0].init.headers as Record<string, string>)["Content-Encoding"]).toBe("gzip");
  });
});

describe("batching", () => {
  test("captures wait 5 seconds, then go in one batch", async () => {
    vi.useFakeTimers();
    const { client, sent } = makeClient();
    client.captureMessage("one");
    client.captureMessage("two");
    client.captureMessage("three");
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toHaveLength(1);
    expect(sent[0].batch.items).toHaveLength(3);
  });

  test("20 items send at once", async () => {
    const { client, sent } = makeClient();
    for (let n = 0; n < 20; n++) client.captureMessage(`m${n}`);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].batch.items).toHaveLength(20);
  });

  test("pagehide sends with keepalive and at most 60 KiB", async () => {
    const { client, sent } = makeClient();
    client.install();
    for (let n = 0; n < 10; n++)
      client.captureMessage(`m${n}`, "info", {
        extra: {
          a: "x".repeat(1000),
          b: "y".repeat(1000),
          c: "z".repeat(1000),
          d: "w".repeat(1000),
          e: "v".repeat(1000),
          f: "u".repeat(1000),
          g: "t".repeat(1000),
          h: "s".repeat(1000),
        },
      });
    window.dispatchEvent(new Event("pagehide"));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].init.keepalive).toBe(true);
    const size = new TextEncoder().encode(sent[0].init.body as string).length;
    expect(size).toBeLessThanOrEqual(60 * 1024);
    const messages = sent[0].batch.items.map((item) => item.data.message?.formatted);
    expect(messages.at(-1)).toBe("m9");
    expect(messages.length).toBeLessThan(10);
    await client.close(0);
  });
});

describe("page hide fallback (J14)", () => {
  test("a keepalive fetch that rejects later falls back to sendBeacon", async () => {
    const beacon = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
    try {
      const { client, sent } = makeClient({}, [new TypeError("keepalive quota")]);
      client.install();
      client.captureMessage("last words");
      window.dispatchEvent(new Event("pagehide"));
      await vi.waitFor(() => expect(beacon).toHaveBeenCalledTimes(1));
      expect(sent).toHaveLength(1);
      const [url, blob] = beacon.mock.calls[0] as unknown as [string, Blob];
      expect(url).toBe(client.transport.endpoint);
      expect(await blob.text()).toContain("last words");
      // The browser refused the request, so this is not an outage.
      expect(client.transport.paused).toBe(false);
      await client.close(0);
    } finally {
      delete (navigator as { sendBeacon?: unknown }).sendBeacon;
    }
  });
});

describe("retries", () => {
  test("a Retry-After of more than one hour waits one hour (J10)", async () => {
    vi.useFakeTimers();
    const { client, sent } = makeClient({}, [
      { status: 503, headers: { "retry-after": "99999999999" } },
    ]);
    client.captureMessage("x");
    void client.flush(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3600 * 1000);
    expect(sent).toHaveLength(2);
  });

  test("a network error and a 5xx answer retry with the same ids, at most 3 times", async () => {
    vi.useFakeTimers();
    const { client, sent } = makeClient({}, [
      new TypeError("offline"),
      { status: 503 },
      { status: 500 },
      { status: 502 },
    ]);
    client.captureMessage("x");
    void client.flush(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sent).toHaveLength(4);
    const ids = new Set(sent.map((s) => s.batch.items[0].id));
    expect(ids.size).toBe(1);
  });

  test("the waits use full jitter: 1 s, then 2 s, then 4 s at most", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.999);
    const { client, sent } = makeClient({}, [{ status: 503 }, { status: 503 }, { status: 503 }]);
    client.captureMessage("x");
    void client.flush(0);
    await vi.advanceTimersByTimeAsync(10);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1990);
    expect(sent).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(3995);
    expect(sent).toHaveLength(4);
  });

  test("429 waits for Retry-After and drops new items meanwhile", async () => {
    vi.useFakeTimers();
    const { client, sent } = makeClient({}, [
      {
        status: 429,
        headers: { "retry-after": "30", "mothtrap-rate-limits": "30::key:rate_limited" },
      },
    ]);
    client.captureMessage("first");
    void client.flush(0);
    await vi.advanceTimersByTimeAsync(10);
    client.captureMessage("dropped");
    expect(client.transport.dropped).toBe(1);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(sent).toHaveLength(2);
    expect(sent[1].batch.items[0].id).toBe(sent[0].batch.items[0].id);
  });

  test("Mothtrap-Rate-Limits comes first, and Rustybar-Rate-Limits is the fallback", () => {
    const both = new Headers({
      "mothtrap-rate-limits": "10::key:rate_limited",
      "rustybar-rate-limits": "20::key:rate_limited",
    });
    expect(answerHeader(both, "rate-limits")).toBe("10::key:rate_limited");
    const old = new Headers({ "rustybar-rate-limits": "20::key:rate_limited" });
    expect(answerHeader(old, "rate-limits")).toBe("20::key:rate_limited");
    expect(answerHeader(new Headers(), "rate-limits")).toBeNull();
  });

  test("the SDK reads Mothtrap-Protocol, or Rustybar-Protocol from an older server", async () => {
    const { client } = makeClient({}, [
      { status: 202, headers: { "mothtrap-protocol": "1.1", "rustybar-protocol": "1.1" } },
      { status: 202, headers: { "rustybar-protocol": "1.0" } },
    ]);
    client.captureMessage("one");
    await client.flush(1000);
    expect(client.transport.serverProtocol).toBe("1.1");
    client.captureMessage("two");
    await client.flush(1000);
    expect(client.transport.serverProtocol).toBe("1.0");
  });

  test("an unsupported type stops that type for the time of the entry", async () => {
    const { client, sent } = makeClient({}, [
      { status: 422, headers: { "rustybar-rate-limits": "86400:event:server:unsupported" } },
    ]);
    client.captureMessage("one");
    await client.flush(1000);
    client.captureMessage("two");
    await client.flush(1000);
    expect(sent).toHaveLength(1);
    expect(client.transport.isBlocked("event")).toBe(true);
    expect(client.transport.isBlocked("feedback")).toBe(false);
  });

  test("413 splits the batch one time", async () => {
    const { client, sent } = makeClient({}, [
      { status: 413, body: { error: { code: "body_too_large" } } },
      { status: 202 },
      { status: 413 },
    ]);
    for (const n of [1, 2, 3, 4]) client.captureMessage(`m${n}`);
    await client.flush(1000);
    expect(sent.map((s) => s.batch.items.length)).toEqual([4, 2, 2]);
  });

  test("202 and 422 are final", async () => {
    const { client, sent } = makeClient({}, [{ status: 422 }]);
    client.captureMessage("x");
    await client.flush(1000);
    expect(sent).toHaveLength(1);
  });
});

describe("refusals", () => {
  for (const [status, code] of [
    [401, "missing_key"],
    [403, "invalid_key"],
    [403, "key_disabled"],
    [403, "server_key_in_browser"],
    [403, "origin_not_allowed"],
    [404, "unknown_version"],
  ] as const) {
    test(`${status} ${code} turns the client off and logs one error`, async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const { client, sent } = makeClient({}, [{ status, body: { error: { code } } }]);
      client.captureMessage("one");
      await client.flush(1000);
      client.captureMessage("two");
      client.captureMessage("three");
      await client.flush(1000);
      expect(sent).toHaveLength(1);
      expect(client.enabled).toBe(false);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0][0]).toContain(code);
    });
  }

  test("400 drops the batch and logs one error, then the client goes on", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({}, [
      { status: 400, body: { error: { code: "invalid_batch" } } },
    ]);
    client.captureMessage("one");
    await client.flush(1000);
    client.captureMessage("two");
    await client.flush(1000);
    expect(sent).toHaveLength(2);
    expect(error).toHaveBeenCalledTimes(1);
  });

  const rejected = { status: "rejected", error: { code: "item_too_large" } };
  test.each([
    [202, { items: [rejected] }, "202 item_too_large"],
    [422, { items: [rejected], error: { code: "no_item_accepted" } }, "422 item_too_large"],
    [422, { error: { code: "no_item_accepted" } }, "422 no_item_accepted"],
  ])("%s with a refused item writes one line with the code", async (status, body, text) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({}, [
      { status, body },
      { status, body },
    ]);
    for (const name of ["one", "two"]) {
      client.captureMessage(name);
      await client.flush(1000);
    }
    expect(sent).toHaveLength(2);
    expect(error.mock.calls).toEqual([
      [
        `[mothtrap] The server refused an event (${text}), so the event is lost. The README has the fix for each code.`,
      ],
    ]);
  });

  test("an HTML answer is dropped with no retry", async () => {
    const { client, sent } = makeClient({}, [{ status: 200, body: "<html>" }]);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    client.captureMessage("one");
    expect(await client.flush(1000)).toBe(true);
    expect(sent).toHaveLength(1);
  });
});

describe("origin_not_allowed (PROTOCOL.md, section 4)", () => {
  const refused = { status: 403, body: { error: { code: "origin_not_allowed" } } };
  const queueOf = (client: ReturnType<typeof makeClient>["client"]) =>
    (client.transport as unknown as { queue: unknown[] }).queue;

  test("one send, then the client is off, the queue is empty and later captures send nothing", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({}, [refused]);
    client.captureMessage("one");
    client.transport.flushQueue();
    await Promise.resolve();
    client.captureMessage("two");
    expect(queueOf(client)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(sent).toHaveLength(1);
    expect(client.enabled).toBe(false);
    expect(queueOf(client)).toHaveLength(0);
    expect(client.captureMessage("three")).toBeUndefined();
    expect(client.captureException(new Error("four"))).toBeUndefined();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(sent).toHaveLength(1);
    expect(error).toHaveBeenCalledTimes(1);
  });

  test("the console error names the page origin and the Keys page", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = makeClient({}, [refused]);
    client.captureMessage("one");
    await client.flush(1000);
    expect(error).toHaveBeenCalledTimes(1);
    const message = String(error.mock.calls[0][0]);
    expect(message).toContain("origin_not_allowed");
    expect(message).toContain(location.origin);
    expect(message).toContain("Keys page of Mothtrap");
    expect(message).not.toContain("Copy the current browser key");
  });

  test("a refusal of one batch drops the next batch and logs one error", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({}, [refused, refused]);
    for (let n = 0; n < 40; n++) client.captureMessage(`m${n}`);
    await client.flush(1000);
    // The SDK sends one request at a time.
    expect(sent).toHaveLength(1);
    expect(client.enabled).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
  });

  test("a refused keepalive request on page hide turns the client off", async () => {
    const beacon = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
    try {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const { client, sent } = makeClient({}, [refused]);
      client.install();
      client.captureMessage("last words");
      window.dispatchEvent(new Event("pagehide"));
      await vi.waitFor(() => expect(client.enabled).toBe(false));
      expect(sent).toHaveLength(1);
      expect(beacon).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledTimes(1);
      expect(String(error.mock.calls[0][0])).toContain(location.origin);
      client.captureMessage("after");
      window.dispatchEvent(new Event("pagehide"));
      await client.close(0);
      expect(sent).toHaveLength(1);
    } finally {
      delete (navigator as { sendBeacon?: unknown }).sendBeacon;
    }
  });

  test("403 with another code keeps the key message", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({}, [
      { status: 403, body: { error: { code: "invalid_key" } } },
    ]);
    client.captureMessage("one");
    await client.flush(1000);
    client.captureMessage("two");
    await client.flush(1000);
    expect(sent).toHaveLength(1);
    expect(client.enabled).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    const message = String(error.mock.calls[0][0]);
    expect(message).toContain("403 invalid_key");
    expect(message).toContain("Copy the current browser key");
    expect(message).not.toContain(location.origin);
  });

  test("a preflight that the server refuses is a network error, and the retry limit stops it", async () => {
    // compress adds Content-Encoding, so the browser sends a preflight. A
    // refused origin fails the preflight, and fetch rejects. The gzip streams
    // do not run with fake timers, so the jitter is 0 ms.
    vi.spyOn(Math, "random").mockReturnValue(0);
    const offline = () => new TypeError("Failed to fetch");
    const { client, sent } = makeClient({ compress: true }, [
      offline(),
      offline(),
      offline(),
      offline(),
      offline(),
    ]);
    client.captureMessage("x");
    await client.flush(2000);
    expect(sent).toHaveLength(4);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sent).toHaveLength(4);
  });
});

describe("retryAfterSeconds", () => {
  test("it reads seconds and an HTTP date", () => {
    expect(retryAfterSeconds("12")).toBe(12);
    expect(retryAfterSeconds(null)).toBeUndefined();
    for (const bad of ["soon", "-5", "1.5", "1e3", "5 seconds", "Monday soon"]) {
      expect(retryAfterSeconds(bad), bad).toBeUndefined();
    }
    const date = new Date(Date.now() + 10_000).toUTCString();
    expect(retryAfterSeconds(date)).toBeGreaterThan(8);
  });
});

describe("close", () => {
  test("a closed client does not send a scheduled retry", async () => {
    vi.useFakeTimers();
    // A fixed jitter: the retry waits 500 ms, after the close.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { client, sent } = makeClient({}, [{ status: 503 }]);
    client.captureMessage("x");
    void client.flush(0);
    await vi.advanceTimersByTimeAsync(10);
    await client.close(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toHaveLength(1);
    expect(client.captureMessage("after")).toBeUndefined();
  });
});
