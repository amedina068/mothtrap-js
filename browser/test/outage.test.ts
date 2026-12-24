// Mothtrap is down, slow or behind a broken proxy (PROTOCOL.md, section 7,
// "The outage pause"). The SDK must not hold, slow or break the page.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { init } from "../src/index";
import type { MothtrapEvent } from "../src/types";
import { KEYS, makeClient, thrown } from "./helpers";

const PAUSE = 60_000;
const down = { status: 503, headers: { "retry-after": "0" } };
const html = (status: number) => ({ status, body: "<html>maintenance</html>" });
const down4 = () => [down, down, down, down];
const texts = (sent: ReturnType<typeof makeClient>["sent"]) =>
  sent.flatMap((request) => request.batch.items.map((item) => item.data.message?.formatted));

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
});

/** Captures one message, sends it and waits a short time. */
async function send(client: ReturnType<typeof makeClient>["client"], text: string): Promise<void> {
  client.captureMessage(text);
  client.transport.flushQueue();
  await vi.advanceTimersByTimeAsync(100);
}

describe("the outage pause", () => {
  test("after 3 retries, the SDK drops the events and sends nothing for 60 seconds", async () => {
    const { client, sent } = makeClient({}, down4());
    await send(client, "first");
    expect(sent).toHaveLength(4);
    for (let n = 0; n < 59; n++) {
      await send(client, `paused ${n}`);
      await vi.advanceTimersByTimeAsync(900);
    }
    expect(sent).toHaveLength(4);
    expect(client.transport.dropped).toBe(60);
    await vi.advanceTimersByTimeAsync(2000);
    await send(client, "back");
    expect(texts(sent).slice(4)).toEqual(["back"]);
  });

  test("a pause writes one log line, not one line for each dropped event", async () => {
    const { client } = makeClient({}, down4());
    await send(client, "first");
    for (let n = 0; n < 20; n++) await send(client, `paused ${n}`);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("sends nothing for 60 seconds");
    expect(error).not.toHaveBeenCalled();
  });

  test("the first send after the pause is one request with no retry, and it starts a new pause", async () => {
    const { client, sent } = makeClient({}, [...down4(), down]);
    await send(client, "first");
    await vi.advanceTimersByTimeAsync(PAUSE);
    await send(client, "probe");
    await send(client, "paused");
    await vi.advanceTimersByTimeAsync(PAUSE - 1000);
    expect(texts(sent)).toEqual(["first", "first", "first", "first", "probe"]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  test("after a good probe, a failed send gets its retries again", async () => {
    const { client, sent } = makeClient({}, [...down4(), { status: 202 }, down]);
    await send(client, "first");
    await vi.advanceTimersByTimeAsync(PAUSE);
    await send(client, "probe");
    await send(client, "later");
    expect(texts(sent).slice(4)).toEqual(["probe", "later", "later"]);
  });

  test("the events that wait when the pause starts are never sent", async () => {
    const { client, sent } = makeClient({}, down4());
    client.captureMessage("first");
    client.transport.flushQueue();
    await Promise.resolve();
    client.captureMessage("waiting");
    await vi.advanceTimersByTimeAsync(PAUSE + 100);
    await send(client, "back");
    expect(texts(sent).slice(4)).toEqual(["back"]);
    expect(client.transport.dropped).toBe(2);
  });

  test("the outagePause option sets the length of the pause", async () => {
    const { client, sent } = makeClient({ outagePause: 2000 }, down4());
    await send(client, "first");
    await vi.advanceTimersByTimeAsync(1700);
    await send(client, "paused");
    await vi.advanceTimersByTimeAsync(300);
    await send(client, "back");
    expect(texts(sent).slice(4)).toEqual(["back"]);
  });

  test("a longer Retry-After wins over the pause", async () => {
    const { client, sent } = makeClient({}, [
      ...down4().slice(1),
      { status: 503, headers: { "retry-after": "300" } },
    ]);
    await send(client, "first");
    await vi.advanceTimersByTimeAsync(299_000);
    await send(client, "paused");
    expect(sent).toHaveLength(4);
  });

  test("Retry-After has a maximum of one hour when the answer is not from Mothtrap", async () => {
    const day = { "retry-after": "86400" };
    const { client, sent } = makeClient({}, [
      { ...html(522), headers: day },
      { status: 522, headers: day, body: { error: { code: "cannot_store" } } },
    ]);
    await send(client, "first");
    await vi.advanceTimersByTimeAsync(3_600_000);
    await send(client, "probe");
    expect(texts(sent)).toEqual(["first", "probe"]);
    await vi.advanceTimersByTimeAsync(3_600_000);
    await send(client, "paused");
    expect(sent).toHaveLength(2);
  });

  test("a second start of a pause does not make it shorter", async () => {
    const { client, sent } = makeClient({}, [
      { ...html(502), headers: { "retry-after": "0" } },
      { ...html(522), headers: { "retry-after": "600" } },
      html(522),
    ]);
    client.captureMessage("first");
    client.transport.flushQueue();
    await vi.advanceTimersByTimeAsync(0);
    const { transport } = client as unknown as { transport: { pause(why: string): void } };
    transport.pause("a test.");
    await vi.advanceTimersByTimeAsync(PAUSE + 1000);
    await send(client, "paused");
    expect(texts(sent)).toEqual(["first", "first"]);
  });

  test("the log line names the host, the cause and the target of a redirect, and never the key", async () => {
    const { client } = makeClient({}, [
      { ...html(302), headers: { location: "https://login.example.com/?next=secret" } },
      new TypeError("Failed to fetch"),
    ]);
    await send(client, "first");
    await vi.advanceTimersByTimeAsync(PAUSE);
    await send(client, "probe");
    const [redirect, network] = warn.mock.calls.map(String);
    expect(redirect).toBe(
      "[mothtrap] errors.example.com: the server answered 302 with a redirect to login.example.com. The answer is not from Mothtrap. The SDK drops the events and sends nothing for 60 seconds.",
    );
    expect(network).toContain("errors.example.com: the connection failed (network error).");
  });

  for (const reply of [html(200), html(302), html(522), html(501)]) {
    test(`an HTML answer with ${reply.status} starts a pause with no retry`, async () => {
      const { client, sent } = makeClient({}, [reply]);
      await send(client, "first");
      await send(client, "paused");
      expect(sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(PAUSE);
      await send(client, "back");
      expect(texts(sent)).toEqual(["first", "back"]);
    });
  }

  for (const status of [401, 403, 404, 405]) {
    test(`${status} with no Mothtrap error code starts a pause, and the client stays on`, async () => {
      const { client, sent } = makeClient({}, [html(status)]);
      await send(client, "first");
      expect(client.enabled).toBe(true);
      await vi.advanceTimersByTimeAsync(PAUSE);
      await send(client, "back");
      expect(texts(sent)).toEqual(["first", "back"]);
    });
  }

  test("the SDK follows no redirect", async () => {
    const { client, sent } = makeClient();
    await send(client, "first");
    expect(sent[0]!.init.redirect).toBe("manual");
  });

  test("a pause does no work for an event that it drops", async () => {
    const beforeSend = vi.fn((event) => event);
    const { client } = makeClient({ beforeSend }, down4());
    await send(client, "first");
    expect(beforeSend).toHaveBeenCalledTimes(1);
    const again = thrown("same error");
    expect(client.captureException(again)).toBeUndefined();
    expect(beforeSend).toHaveBeenCalledTimes(1);
    // The SDK did not send the error, so the app can capture it again later.
    await vi.advanceTimersByTimeAsync(PAUSE);
    expect(client.captureException(again)).toBeDefined();
  });
});

describe("a server that does not answer", () => {
  /** A client with a server that never answers. It counts the open requests. */
  function stuck(options = {}) {
    const state = { open: 0, most: 0, total: 0 };
    const fetch = ((_url: string, init: RequestInit) => {
      state.total++;
      state.most = Math.max(state.most, ++state.open);
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          state.open--;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }) as typeof globalThis.fetch;
    return { ...makeClient({ fetch, maxEventsPerPage: 10_000, ...options }), state };
  }

  test("the SDK has one open request at a time", async () => {
    const { client, state } = stuck();
    for (let n = 0; n < 60; n++) client.captureMessage(`m${n}`);
    await vi.advanceTimersByTimeAsync(300);
    expect(state.most).toBe(1);
  });

  test("the queue has a limit by count, and the retries are in the count", async () => {
    const { client } = stuck();
    const ids = Array.from({ length: 300 }, (_, n) => client.captureMessage(`m${n}`));
    expect(ids.filter(Boolean)).toHaveLength(100);
    expect(client.transport.overflow).toBe(200);
  });

  test("the queue has a limit by bytes", async () => {
    const { client } = stuck({ maxQueueBytes: 100_000 });
    const extra = Object.fromEntries(
      Array.from({ length: 30 }, (_, n) => [`k${n}`, "x".repeat(1000)]),
    );
    const ids = Array.from({ length: 10 }, () => client.captureMessage("m", "info", { extra }));
    expect(ids.filter(Boolean)).toHaveLength(3);
  });

  test("the limit by bytes counts the batch that sends now", async () => {
    const { client, state } = stuck({ maxQueueBytes: 100_000 });
    const extra = Object.fromEntries(
      Array.from({ length: 30 }, (_, n) => [`k${n}`, "x".repeat(1000)]),
    );
    const capture = () => client.captureMessage("m", "info", { extra });
    const first = [capture(), capture()];
    client.transport.flushQueue();
    await vi.advanceTimersByTimeAsync(100);
    expect(state.open).toBe(1);
    expect([...first, capture(), capture()].filter(Boolean)).toHaveLength(3);
  });

  test("two flushes in the same tick open one request", async () => {
    const { client, state } = stuck();
    for (let n = 0; n < 40; n++) client.captureMessage(`m${n}`);
    client.transport.flushQueue();
    client.transport.flushQueue();
    await vi.advanceTimersByTimeAsync(100);
    expect(state.most).toBe(1);
  });

  test("a pause that starts in the first half of a split batch stops the second half", async () => {
    const { client, sent } = makeClient(
      {},
      [{ status: 413 }, html(522)].map((reply) => ({
        ...reply,
        ...(reply.status === 413 ? { body: { error: { code: "body_too_large" } } } : {}),
      })),
    );
    client.captureMessage("one");
    client.captureMessage("two");
    client.transport.flushQueue();
    await vi.advanceTimersByTimeAsync(1000);
    expect(texts(sent)).toEqual(["one", "two", "one"]);
    expect(client.transport.dropped).toBe(2);
  });

  test("a batch that the server refuses for its size counts as lost, with one line", async () => {
    const { client } = makeClient({}, [
      { status: 413, body: { error: { code: "body_too_large" } } },
      { status: 400, body: { error: { code: "bad_request" } } },
    ]);
    await send(client, "too large");
    expect(client.transport.dropped).toBe(1);
    expect(error.mock.calls.map(String)).toEqual([expect.stringContaining("413 body_too_large")]);
    await send(client, "bad");
    expect(client.transport.dropped).toBe(2);
    expect(client.transport.paused).toBe(false);
  });

  test("flush resolves false at once when the next retry is after its time limit", async () => {
    const { client, sent } = makeClient({}, [{ status: 503, headers: { "retry-after": "30" } }]);
    client.captureMessage("x");
    const done = vi.fn();
    void client.flush(5000).then(done);
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toHaveLength(1);
    expect(done).toHaveBeenCalledWith(false);
  });

  /** An answer whose body gives a small chunk each 100 ms and never ends. */
  const endless = (status: number, headers = {}) => {
    const read = { bytes: 0, cancelled: false };
    const fetch = (async () => {
      const body = new ReadableStream({
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          const chunk = new Uint8Array(16 * 1024).fill(120);
          read.bytes += chunk.length;
          controller.enqueue(chunk);
        },
        cancel() {
          read.cancelled = true;
        },
      });
      return new Response(body, { status, headers });
    }) as unknown as typeof globalThis.fetch;
    return { read, ...makeClient({ fetch }) };
  };

  for (const status of [200, 400, 403]) {
    test(`an endless ${status} body stops at the size limit`, async () => {
      const { client, read } = endless(status);
      client.captureMessage("x");
      const done = vi.fn();
      void client.flush(60_000).then(done);
      await vi.advanceTimersByTimeAsync(11_000);
      expect(done).toHaveBeenCalledWith(true);
      expect(read.bytes).toBeLessThan(200 * 1024);
    });
  }

  for (const [name, start, line] of [
    ["stops", () => {}, "the request timed out."],
    [
      "breaks",
      (controller: ReadableStreamDefaultController) => controller.error(new TypeError("reset")),
      "the connection failed (network error).",
    ],
  ] as const) {
    test(`a body that ${name} in the middle is a failed send, with its retries`, async () => {
      const fetch = vi.fn(async () => new Response(new ReadableStream({ start }), { status: 202 }));
      const { client } = makeClient({
        fetch: fetch as unknown as typeof globalThis.fetch,
        timeout: 3000,
      });
      client.captureMessage("x");
      const done = vi.fn();
      void client.flush(60_000).then(done);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(done).toHaveBeenCalledWith(true);
      expect(fetch).toHaveBeenCalledTimes(4);
      expect(warn.mock.calls.map(String)).toEqual([
        `[mothtrap] errors.example.com: ${line} The SDK drops the events and sends nothing for 60 seconds.`,
      ]);
    });
  }

  test("a body that has no end does not change a rate limit", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(new ReadableStream({ start() {} }), {
          status: 429,
          headers: { "retry-after": "7200" },
        }),
    );
    const { client } = makeClient({ fetch: fetch as unknown as typeof globalThis.fetch });
    client.captureMessage("x");
    client.transport.flushQueue();
    await vi.advanceTimersByTimeAsync(3_000_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(client.transport.isBlocked("event")).toBe(true);
    expect(client.transport.paused).toBe(false);
  });

  test("no batch goes out with 0 items when the page hide takes the queue", async () => {
    const batches: string[][] = [];
    const fetch = (async (_url: string, init: RequestInit) => {
      const { items } = JSON.parse(init.body as string);
      batches.push(
        items.map(
          (item: { data: { message: { formatted: string } } }) => item.data.message.formatted,
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      return new Response('{"items":[]}', { status: 202 });
    }) as typeof globalThis.fetch;
    const { client } = makeClient({ fetch });
    client.install();
    client.captureMessage("one");
    client.transport.flushQueue();
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(1000);
    // The first batch sends, and the page hide takes the event of the second one.
    client.captureMessage("two");
    client.transport.flushQueue();
    await vi.advanceTimersByTimeAsync(10);
    client.captureMessage("three");
    client.transport.flushQueue();
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(batches).toEqual([["one"], ["two"], ["three"]]);
    await client.close(0);
  });

  test("one request takes 10 seconds at most, for each value of the timeout option", async () => {
    // The wait before a retry is random. A long one keeps the retry out of the test.
    const random = vi.spyOn(Math, "random").mockReturnValue(0.9);
    const { client, state } = stuck({ timeout: 60_000 });
    client.captureMessage("x");
    client.transport.flushQueue();
    await vi.advanceTimersByTimeAsync(9900);
    expect(state.open).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(state.open).toBe(0);
    random.mockRestore();
  });
});

describe("the page hide", () => {
  const hide = () => window.dispatchEvent(new Event("pagehide"));
  const big = { extra: { a: "x".repeat(1000), b: "x".repeat(1000), c: "x".repeat(1000) } };
  const sizeOf = (request: { init: RequestInit }) =>
    new TextEncoder().encode(request.init.body as string).length;

  test("the SDK takes less than half of the keepalive quota, with the newest events", async () => {
    const { client, sent } = makeClient();
    client.install();
    for (let n = 0; n < 19; n++) client.captureMessage(`m${n}`, "info", big);
    hide();
    hide();
    await vi.advanceTimersByTimeAsync(10);
    expect(sent[0]!.init.keepalive).toBe(true);
    expect(sizeOf(sent[0]!)).toBeLessThanOrEqual(30 * 1024);
    expect(texts(sent.slice(0, 1)).at(-1)).toBe("m18");
    // The page stays open: the other events go out in the usual batch.
    await vi.advanceTimersByTimeAsync(5000);
    expect(texts(sent).sort()).toEqual(Array.from({ length: 19 }, (_, n) => `m${n}`).sort());
    await client.close(0);
  });

  test("while a keepalive request is open, a second page hide starts no other", async () => {
    const fetch = vi.fn(() => new Promise<Response>(() => {}));
    const { client } = makeClient({ fetch });
    client.install();
    for (let n = 0; n < 19; n++) client.captureMessage(`m${n}`, "info", big);
    hide();
    hide();
    await vi.advanceTimersByTimeAsync(10);
    expect(fetch).toHaveBeenCalledTimes(1);
    await client.close(0);
  });

  test("an event that comes after the first page hide goes out too", async () => {
    const batches: string[][] = [];
    const fetch = ((_url: string, init: RequestInit) => {
      const { items } = JSON.parse(init.body as string);
      batches.push(items.map((item: { data: MothtrapEvent }) => item.data.message!.formatted));
      return new Promise(() => {});
    }) as typeof globalThis.fetch;
    const { client } = makeClient({ fetch });
    client.install();
    client.captureMessage("one");
    // Chromium sends pagehide first, and visibilitychange second.
    const late = () => client.captureMessage("two");
    addEventListener("pagehide", late);
    hide();
    removeEventListener("pagehide", late);
    hide();
    hide();
    expect(batches).toEqual([["one"], ["two"]]);
    // The server does not answer. Both events go back to the queue, one time each.
    await vi.advanceTimersByTimeAsync(3100);
    expect(client.transport.waiting).toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(batches.slice(2).map((batch) => batch.sort())).toEqual([["one", "two"]]);
    await client.close(0);
  });

  test("the open keepalive requests share less than half of the quota", async () => {
    // A long wait before the usual send keeps it out of the test.
    const random = vi.spyOn(Math, "random").mockReturnValue(0.9);
    const sizes: number[] = [];
    const fetch = ((_url: string, init: RequestInit) => {
      if (init.keepalive) sizes.push(sizeOf({ init }));
      return new Promise(() => {});
    }) as typeof globalThis.fetch;
    const { client } = makeClient({ fetch });
    client.install();
    for (let n = 0; n < 12; n++) {
      client.captureMessage(`m${n}`, "info", big);
      hide();
    }
    expect(sizes.length).toBeGreaterThan(5);
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(32 * 1024);
    // After the time limit, the next page hide has the full space again.
    const before = sizes.length;
    await vi.advanceTimersByTimeAsync(3100);
    hide();
    expect(sizes.length).toBe(before + 1);
    expect(sizes.at(-1)).toBeGreaterThan(20 * 1024);
    random.mockRestore();
    await client.close(0);
  });

  test("a fault while the SDK collects the events loses no event", async () => {
    const { client, sent } = makeClient();
    client.install();
    for (let n = 0; n < 3; n++) client.captureMessage(`m${n}`);
    const transport = client.transport as unknown as { remove(start: number, n: number): unknown };
    const remove = transport.remove.bind(transport);
    let calls = 0;
    vi.spyOn(transport, "remove").mockImplementation((start, n) => {
      if (++calls === 2) throw new RangeError("Maximum call stack size exceeded");
      return remove(start, n);
    });
    hide();
    expect(sent).toHaveLength(0);
    expect(client.transport.waiting).toBe(3);
    await vi.advanceTimersByTimeAsync(6000);
    expect(texts(sent).sort()).toEqual(["m0", "m1", "m2"]);
    await client.close(0);
  });

  test("the SDK gives the quota back after 3 seconds when the server does not answer", async () => {
    const signals: AbortSignal[] = [];
    const fetch = ((_url: string, init: RequestInit) => {
      signals.push(init.signal as AbortSignal);
      return new Promise(() => {});
    }) as typeof globalThis.fetch;
    const { client } = makeClient({ fetch });
    client.install();
    client.captureMessage("one");
    hide();
    await vi.advanceTimersByTimeAsync(3100);
    expect(signals[0]?.aborted).toBe(true);
    expect(client.transport.paused).toBe(false);
    // The usual sender sends the event again, and the next page hide has its own request.
    await vi.advanceTimersByTimeAsync(1000);
    expect(signals).toHaveLength(2);
    client.captureMessage("two");
    hide();
    expect(signals).toHaveLength(3);
    await client.close(0);
  });

  const crumb = (n: number, size = 1000) => ({ message: `crumb ${n} ${"x".repeat(size)}` });
  const crumbs = (request: ReturnType<typeof makeClient>["sent"][0], index: number) =>
    request.batch.items[index]!.data.breadcrumbs!.map((item) => item.message!.split(" ")[1]);

  test("a large event goes out with its newest breadcrumbs, and the older events too", async () => {
    const { client, sent } = makeClient();
    client.install();
    for (let n = 0; n < 4; n++) client.captureMessage(`m${n}`, "info", big);
    for (let n = 0; n < 50; n++) client.addBreadcrumb(crumb(n));
    client.captureMessage("large");
    hide();
    await vi.advanceTimersByTimeAsync(10);
    expect(texts(sent)).toEqual(["m0", "m1", "m2", "m3", "large"]);
    expect(sizeOf(sent[0]!)).toBeLessThanOrEqual(30 * 1024);
    const kept = crumbs(sent[0]!, 4);
    expect(kept.length).toBeGreaterThan(5);
    expect(kept).toEqual(Array.from({ length: 50 }, (_, n) => `${n}`).slice(-kept.length));
    await client.close(0);
  });

  test("an event that is too large with no breadcrumbs does not stop the other events", async () => {
    const { client, sent } = makeClient();
    client.install();
    for (let n = 0; n < 3; n++) client.captureMessage(`m${n}`);
    const extra = Object.fromEntries(
      Array.from({ length: 40 }, (_, n) => [`k${n}`, "x".repeat(1000)]),
    );
    client.captureMessage("huge", "info", { extra });
    hide();
    await vi.advanceTimersByTimeAsync(10);
    expect(texts(sent)).toEqual(["m0", "m1", "m2"]);
    // The page lives: the large event goes out in the usual batch.
    await vi.advanceTimersByTimeAsync(5000);
    expect(texts(sent)).toEqual(["m0", "m1", "m2", "huge"]);
    await client.close(0);
  });

  test("breadcrumbs that are not a list do not stop the send", async () => {
    const { client, sent } = makeClient({
      beforeSend: (event) =>
        event.message?.formatted === "bad"
          ? Object.assign(event, { breadcrumbs: "x".repeat(40_000) })
          : event,
    });
    client.install();
    client.captureMessage("good");
    client.captureMessage("bad");
    hide();
    await vi.advanceTimersByTimeAsync(10);
    expect(texts(sent)).toEqual(["good", "bad"]);
    await client.close(0);
  });

  test("one page hide sends 100 events at most", async () => {
    const { client, sent } = makeClient({ maxQueueSize: 1000, maxEventsPerPage: 1000 });
    const { transport } = client;
    // The usual sender is busy, so the queue has more than one batch.
    for (let n = 0; n < 150; n++) {
      const event = {
        timestamp: "2026-12-23T00:00:00.000Z",
        platform: "javascript",
        level: "info",
        message: { formatted: "x" },
      };
      const json = JSON.stringify(event);
      const id = `0190a5b0-0000-7000-8000-${String(n).padStart(12, "0")}`;
      transport.add({ type: "event", id, json, size: json.length });
    }
    transport.flushQueue(true);
    await vi.advanceTimersByTimeAsync(0);
    const [first] = sent.filter((request) => request.init.keepalive);
    expect(first!.batch.items).toHaveLength(100);
    expect(first!.batch.items.at(-1)!.id).toContain("000149");
  });

  const ids = (request: ReturnType<typeof makeClient>["sent"][0]) =>
    request.batch.items.map((item) => item.id);

  for (const [name, reply, wait] of [
    ["503", { status: 503 }, 1000],
    ["503 with Retry-After", { status: 503, headers: { "retry-after": "20" } }, 20_000],
    ["429", { status: 429, headers: { "retry-after": "20" } }, 20_000],
    ["413", { status: 413, body: { error: { code: "body_too_large" } } }, 1000],
    ["an HTML page", html(200), 1000],
  ] as const) {
    test(`after ${name}, the events go back to the front of the queue with the same ids`, async () => {
      const { client, sent } = makeClient({}, [reply as never]);
      client.install();
      client.captureMessage("one");
      client.captureMessage("two");
      hide();
      await vi.advanceTimersByTimeAsync(10);
      expect(sent).toHaveLength(1);
      expect(client.transport.waiting).toBe(2);
      expect(client.transport.paused).toBe(false);
      client.captureMessage("three");
      await vi.advanceTimersByTimeAsync(wait - 100);
      if (wait > 1000) expect(sent).toHaveLength(1);
      hide();
      if (wait > 1000) expect(sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(5200);
      expect(texts(sent).slice(2, 4)).toEqual(["one", "two"]);
      expect(sent.slice(1).flatMap(ids).slice(0, 2)).toEqual(ids(sent[0]!));
      expect(client.transport.dropped).toBe(name === "429" ? 1 : 0);
      expect(warn).toHaveBeenCalledTimes(name === "429" ? 1 : 0);
      await client.close(0);
    });
  }

  test("a network error does not pause, and the usual sender sends the events again", async () => {
    let up = false;
    const good = makeClient();
    const { fetch: ok } = good.client.options as { fetch: typeof globalThis.fetch };
    const fetch = (async (url: string, init: RequestInit) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (!up) throw new TypeError("Failed to fetch");
      return ok(url, init);
    }) as typeof globalThis.fetch;
    const { client } = makeClient({ fetch });
    client.install();
    client.captureMessage("one");
    hide();
    client.captureMessage("two");
    await vi.advanceTimersByTimeAsync(60);
    up = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(texts(good.sent)).toEqual(["one", "two"]);
    expect(warn).not.toHaveBeenCalled();
    await client.close(0);
  });

  test("the events of an open page-hide request count in the limits of the queue", async () => {
    const fetch = vi.fn(() => new Promise<Response>(() => {}));
    const { client } = makeClient({ fetch, maxQueueSize: 5, maxQueueBytes: 4000 });
    client.install();
    for (let n = 0; n < 4; n++) client.captureMessage(`m${n}`);
    hide();
    expect(client.captureMessage("m4")).toBeDefined();
    expect(client.captureMessage("too many")).toBeUndefined();
    await client.close(0);
    const small = makeClient({ fetch, maxQueueBytes: 4000 }).client;
    small.captureMessage("x", "info", {
      extra: { a: "x".repeat(1000), b: "x".repeat(1000), c: "x".repeat(1000) },
    });
    small.transport.flushQueue(true);
    expect(small.captureMessage("y", "info", { extra: { a: "x".repeat(1000) } })).toBeUndefined();
  });

  test("the events that went back count in the bytes of the queue", async () => {
    const { client } = makeClient({ maxQueueBytes: 4500 }, [
      { status: 503, headers: { "retry-after": "20" } },
    ]);
    client.captureMessage("one", "info", big);
    client.transport.flushQueue(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(client.captureMessage("two", "info", big)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(client.captureMessage("three", "info", big)).toBeDefined();
  });

  test("the events of a page-hide request that fails after close or after a pause are lost", async () => {
    for (const end of ["close", "pause"]) {
      const { client, sent } = makeClient({}, [{ status: 503, headers: { "retry-after": "0" } }]);
      client.captureMessage("one");
      client.transport.flushQueue(true);
      if (end === "close") client.transport.close();
      else (client.transport as unknown as { pause(why: string): void }).pause("a test.");
      await vi.advanceTimersByTimeAsync(5000);
      expect(sent).toHaveLength(1);
      expect(client.transport.dropped).toBe(1);
      expect(client.transport.waiting).toBe(0);
    }
  });

  test("a page that closes sends a refused request one time, with sendBeacon", async () => {
    const beacon = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
    try {
      const { client, sent } = makeClient({}, [new TypeError("keepalive quota")]);
      client.install();
      client.captureMessage("last");
      hide();
      // Only microtasks run between the two events of a page that closes.
      for (let n = 0; n < 50; n++) await Promise.resolve();
      expect(beacon).toHaveBeenCalledTimes(1);
      hide();
      for (let n = 0; n < 50; n++) await Promise.resolve();
      expect(sent).toHaveLength(1);
      expect(beacon).toHaveBeenCalledTimes(1);
      // The page did not close. The result of the beacon is not known.
      await vi.advanceTimersByTimeAsync(2100);
      expect(sent).toHaveLength(2);
      expect(ids(sent[1]!)).toEqual(ids(sent[0]!));
      await client.close(0);
    } finally {
      delete (navigator as { sendBeacon?: unknown }).sendBeacon;
    }
  });

  test("the SDK sends nothing on page hide during a pause", async () => {
    const { client, sent } = makeClient({}, [html(502), ...down4()]);
    client.install();
    await send(client, "first");
    await vi.advanceTimersByTimeAsync(10_000);
    const before = sent.length;
    client.captureMessage("paused");
    hide();
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toHaveLength(before);
    await client.close(0);
  });
});

describe("the wait after a rate limit", () => {
  const limited = (seconds: number) => ({
    status: 429,
    headers: { "retry-after": String(seconds) },
  });

  test("a 429 writes one line, and the line is not a breadcrumb", async () => {
    const { client, sent } = makeClient({ breadcrumbs: { console: true } }, [limited(30)]);
    client.install();
    await send(client, "first");
    for (let n = 0; n < 20; n++) await send(client, `lost ${n}`);
    expect(warn).toHaveBeenCalledTimes(1);
    const [line] = warn.mock.calls[0]!;
    expect(line).toMatch(/^\[mothtrap\] errors\.example\.com: .*429.*drops.*30 seconds\.$/);
    await vi.advanceTimersByTimeAsync(31_000);
    await send(client, "after");
    expect(sent.at(-1)!.batch.items[0]!.data.breadcrumbs ?? []).toEqual([]);
    await client.close(0);
  });

  test("the retries of one batch write one line, and a longer wait writes one more", async () => {
    const { client } = makeClient({}, [limited(1), limited(1), limited(600)]);
    await send(client, "first");
    await vi.advanceTimersByTimeAsync(3000);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[1]![0]).toContain("600 seconds");
  });

  test("after a good answer, a new wait of the same length writes a new line", async () => {
    const { client } = makeClient({}, [limited(1), { status: 202 }, limited(1)]);
    await send(client, "first");
    await vi.advanceTimersByTimeAsync(1100);
    await send(client, "second");
    expect(warn).toHaveBeenCalledTimes(2);
  });

  test("a wait that Mothtrap asks for has no limit of one hour, and a very long wait never runs at once", async () => {
    for (const [seconds, early] of [
      [7200, 7100],
      [9_999_999_999, 100_000],
    ] as const) {
      const body = { error: { code: "overloaded", message: "x" } };
      const headers = { "retry-after": String(seconds) };
      const { client, sent } = makeClient({}, [{ status: 503, headers, body }]);
      await send(client, "first");
      await vi.advanceTimersByTimeAsync(early * 1000);
      expect(sent).toHaveLength(1);
      if (seconds > 7200) continue;
      await vi.advanceTimersByTimeAsync(200_000);
      expect(sent).toHaveLength(2);
    }
  });

  test("a limit in a good answer writes one line, but not for a type that the SDK does not send", async () => {
    const answer = (limits: string) => ({
      status: 202,
      headers: { "mothtrap-rate-limits": limits },
    });
    const { client } = makeClient({}, [answer("60:transaction"), answer("60:event")]);
    await send(client, "first");
    expect(warn).not.toHaveBeenCalled();
    await send(client, "second");
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("the key", () => {
  const secret = KEYS.browser;
  test.each(["\n", " ", "\t", "\u0000", "\u00e9", "\ud800"])(
    "a key with a bad character (%j) turns the SDK off with one line that does not show it",
    async (bad) => {
      const lines = [error, warn].map((spy) => spy.mockClear());
      const fetch = vi.fn();
      const key = `${secret.slice(0, 20)}${bad}${secret.slice(20)}`;
      const client = init({ url: "https://errors.example.com", key, fetch });
      client?.captureMessage("x");
      await client?.flush(100);
      const all = lines.flatMap((spy) => spy.mock.calls.flat().map(String));
      expect(all).toHaveLength(1);
      expect(all[0]).toMatch(/^\[mothtrap\] The key/);
      expect(all[0]).not.toContain(secret.slice(0, 12));
      expect(fetch).not.toHaveBeenCalled();
      await client?.close(0);
    },
  );

  test("the encoded key of the query string does not go into a log line", async () => {
    const key = "mtp_a+b/c=d&0123456789";
    const beforeSend = () => {
      throw new Error(`bad URL ?key=${encodeURIComponent(key)}`);
    };
    const client = init({ url: "https://errors.example.com", key, beforeSend });
    client!.captureMessage("x");
    expect(String(error.mock.calls[0]![0])).toContain("?key=[Filtered]");
    await client!.close(0);
  });

  test("the key in the text of an error does not go into a log line", async () => {
    const client = init({
      url: "https://errors.example.com",
      key: secret,
      beforeSend: () => {
        throw new Error(`bad header Bearer ${secret}`);
      },
    });
    client!.captureMessage("x");
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain("Bearer [Filtered]");
    await client!.close(0);
  });
});

describe("a full queue", () => {
  test("a small maxQueueSize sends at once when the queue has this count", async () => {
    const { client, sent } = makeClient({ maxQueueSize: 3 });
    for (let n = 0; n < 3; n++) client.captureMessage(`m${n}`);
    await vi.advanceTimersByTimeAsync(1);
    expect(texts(sent)).toEqual(["m0", "m1", "m2"]);
  });

  test("an event that does not fit in maxQueueBytes sends the queue at once", async () => {
    const { client, sent } = makeClient({ maxQueueBytes: 3000 });
    const extra = { text: "x".repeat(900) };
    for (let n = 0; n < 10; n++) client.captureMessage(`m${n}`, "info", { extra });
    await vi.advanceTimersByTimeAsync(1);
    expect(texts(sent).length).toBeGreaterThan(0);
    expect(client.transport.overflow).toBe(10 - texts(sent).length);
  });

  test("it has its own counter and one line, until the queue is empty again", async () => {
    const { client } = makeClient({ maxQueueSize: 3 });
    for (let round = 1; round <= 2; round++) {
      for (let n = 0; n < 10; n++) client.captureMessage(`m${n}`);
      await vi.advanceTimersByTimeAsync(100);
      expect(warn).toHaveBeenCalledTimes(round);
      expect(client.transport.overflow).toBe(7 * round);
    }
    expect(warn.mock.calls[0]![0]).toContain("the queue is full");
    expect(client.transport.dropped).toBe(0);
  });
});
