// Mothtrap is down, slow or behind a broken proxy (PROTOCOL.md, section 7,
// "The outage pause"). The SDK must not hold, slow or break the page.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeClient, thrown } from "./helpers";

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
    expect(client.transport.dropped).toBe(200);
  });

  test("the queue has a limit by bytes", async () => {
    const { client } = stuck({ maxQueueBytes: 100_000 });
    const extra = Object.fromEntries(
      Array.from({ length: 30 }, (_, n) => [`k${n}`, "x".repeat(1000)]),
    );
    const ids = Array.from({ length: 10 }, () => client.captureMessage("m", "info", { extra }));
    expect(ids.filter(Boolean)).toHaveLength(3);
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

  test("a body that stops in the middle ends at the time limit", async () => {
    const fetch = (async () =>
      new Response(new ReadableStream({ start() {} }), {
        status: 403,
      })) as unknown as typeof globalThis.fetch;
    const { client } = makeClient({ fetch, timeout: 3000 });
    client.captureMessage("x");
    const done = vi.fn();
    void client.flush(60_000).then(done);
    await vi.advanceTimersByTimeAsync(3100);
    expect(done).toHaveBeenCalledWith(true);
    expect(client.enabled).toBe(true);
  });

  test("one request takes 10 seconds at most, for each value of the timeout option", async () => {
    const { client, state } = stuck({ timeout: 60_000 });
    client.captureMessage("x");
    client.transport.flushQueue();
    await vi.advanceTimersByTimeAsync(9900);
    expect(state.open).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(state.open).toBe(0);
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
    client.captureMessage("two");
    hide();
    expect(signals).toHaveLength(1);
    await client.close(0);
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
