import { afterEach, describe, expect, test, vi } from "vitest";
import { NodeClient } from "../src/client";
import { isInternalHost, urlProblem } from "../src/url";
import { fakeFetch, KEYS, makeClient, sentEvents } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
});

describe("the request", () => {
  test("the key is in the Authorization header, with the protocol header and the SDK user agent", async () => {
    const { client, sent } = makeClient();
    client.captureMessage("hello");
    await sentEvents(client, sent);
    const [request] = sent;
    expect(request!.url).toBe("https://errors.example.com/api/ingest/v1/batch");
    expect(request!.url).not.toContain(KEYS.server);
    expect(request!.headers).toMatchObject({
      Authorization: `Bearer ${KEYS.server}`,
      "Content-Type": "application/json",
      "Mothtrap-Protocol": "1.3",
      "User-Agent": expect.stringMatching(/^mothtrap\.javascript\.node\/\d+\.\d+\.\d+/),
    });
    expect(request!.headers["Rustybar-Protocol"]).toBeUndefined();
    expect(request!.headers["Content-Encoding"]).toBeUndefined();
  });

  test("a body larger than 1 KiB is sent with gzip", async () => {
    const { client, sent } = makeClient();
    client.captureMessage("large", "info", {
      extra: { text: "x".repeat(1000), more: "y".repeat(1000) },
    });
    await sentEvents(client, sent);
    expect(sent[0]!.headers["Content-Encoding"]).toBe("gzip");
    expect(sent[0]!.batch.items).toHaveLength(1);
  });

  test("compress: false sends no gzip", async () => {
    const { client, sent } = makeClient({ compress: false });
    client.captureMessage("large", "info", {
      extra: { text: "x".repeat(1000), more: "y".repeat(1000) },
    });
    await sentEvents(client, sent);
    expect(sent[0]!.headers["Content-Encoding"]).toBeUndefined();
  });

  test("captures before one flush go in one batch", async () => {
    const { client, sent } = makeClient();
    for (let n = 0; n < 3; n++) client.captureMessage(`message ${n}`);
    await sentEvents(client, sent);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.batch.items).toHaveLength(3);
  });

  test("50 events make a batch at once, with no flush", async () => {
    const { client, sent } = makeClient();
    for (let n = 0; n < 50; n++) client.captureMessage(`message ${n}`);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.batch.items).toHaveLength(50);
  });
});

describe("the queue bound", () => {
  test("a new event is dropped when maxQueueSize events wait to send", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = fakeFetch();
    const client = new NodeClient({
      url: "https://errors.example.com",
      key: KEYS.server,
      globalHandlers: false,
      maxQueueSize: 3,
      fetch: async (input, init) => {
        await gate;
        return fake.fetch(input, init);
      },
    });
    const sent = fake.sent;
    for (let n = 0; n < 3; n++) client.captureMessage(`kept ${n}`);
    client.transport.flushQueue();
    client.captureMessage("dropped");
    expect(client.transport.overflow).toBe(1);
    release();
    await client.flush(2000);
    client.captureMessage("after");
    await client.flush(2000);
    const messages = sent.flatMap((request) =>
      request.batch.items.map((item) => item.data.message?.formatted),
    );
    expect(messages).toEqual(["kept 0", "kept 1", "kept 2", "after"]);
  });
});

describe("the time of a send", () => {
  const FAKE = { toFake: ["Date", "performance", "setTimeout", "clearTimeout"] } as const;

  /** Runs for this time in steps of 100 ms. It gives the time and the count of each batch. */
  async function batches(ms: number, capture: (time: number) => boolean) {
    vi.useFakeTimers({ toFake: [...FAKE.toFake] });
    const { client, sent } = makeClient({ compress: false });
    const out: [time: number, count: number][] = [];
    for (let time = 0; time <= ms; time += 100) {
      if (capture(time)) client.captureMessage(`m${time}`);
      await vi.advanceTimersByTimeAsync(100);
      for (const { batch } of sent.splice(0)) out.push([time + 100, batch.items.length]);
    }
    return out;
  }

  test("the first event after a quiet time goes out in 100 ms", async () => {
    expect(await batches(20_000, (time) => time === 0 || time === 9000)).toEqual([
      [100, 1],
      [9100, 1],
    ]);
  });

  test("the events that follow wait for the batch of 5 seconds", async () => {
    expect(await batches(20_000, (time) => time <= 2000 && time % 1000 === 0)).toEqual([
      [100, 1],
      [6000, 2],
    ]);
  });

  test("a long burst makes one more request than one request each 5 seconds", async () => {
    const all = await batches(29_900, (time) => time % 200 === 0);
    expect(all[0]).toEqual([100, 1]);
    expect(all.length).toBeLessThanOrEqual(1 + 30 / 5);
    for (const [index, [time]] of all.slice(2).entries()) {
      expect(time - all[index + 1]![0]).toBeGreaterThanOrEqual(5000);
    }
  });

  test("during a slow request, the next event waits for the batch", async () => {
    vi.useFakeTimers({ toFake: [...FAKE.toFake] });
    const times: number[] = [];
    const started = performance.now();
    const fetch = (async () => {
      times.push(performance.now() - started);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return new Response('{"items":[]}', { status: 202 });
    }) as typeof globalThis.fetch;
    const { client } = makeClient({ compress: false, fetch });
    client.captureMessage("one");
    await vi.advanceTimersByTimeAsync(1000);
    client.captureMessage("two");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(times).toEqual([100, 6000]);
  });

  test("a full batch does not wait", async () => {
    vi.useFakeTimers({ toFake: [...FAKE.toFake] });
    const { client, sent } = makeClient({ compress: false });
    for (let n = 0; n < 50; n++) client.captureMessage(`m${n}`);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(1);
  });

  test("events at the same time go out in one batch", async () => {
    vi.useFakeTimers({ toFake: [...FAKE.toFake] });
    const { client, sent } = makeClient({ compress: false });
    for (let n = 0; n < 20; n++) client.captureMessage(`m${n}`);
    await vi.advanceTimersByTimeAsync(100);
    expect(sent.map(({ batch }) => batch.items.length)).toEqual([20]);
  });
});

describe("the answers", () => {
  test("429 with Retry-After drops new events until the time is over", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    const { client, sent } = makeClient({}, [{ status: 429, headers: { "retry-after": "30" } }]);
    client.captureMessage("limited");
    client.transport.flushQueue();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await vi.waitFor(() => expect(client.transport.isBlocked("event")).toBe(true));
    client.captureMessage("dropped");
    expect(client.transport.dropped).toBe(1);
    vi.advanceTimersByTime(31_000);
    expect(client.transport.isBlocked("event")).toBe(false);
  });

  test("Mothtrap-Rate-Limits with the reason unsupported stops the type", async () => {
    const { client, sent } = makeClient({}, [
      { status: 422, headers: { "mothtrap-rate-limits": "86400:event:server:unsupported" } },
    ]);
    client.captureMessage("first");
    await sentEvents(client, sent);
    client.captureMessage("second");
    await client.flush(500);
    expect(sent).toHaveLength(1);
    expect(client.transport.isBlocked("event")).toBe(true);
  });

  test("the old header Rustybar-Rate-Limits also works", async () => {
    const { client, sent } = makeClient({}, [
      {
        status: 422,
        headers: { "rustybar-rate-limits": "60::server:unsupported", "rustybar-protocol": "1.0" },
      },
    ]);
    client.captureMessage("first");
    await sentEvents(client, sent);
    expect(client.transport.isBlocked("event")).toBe(true);
    expect(client.transport.serverProtocol).toBe("1.0");
  });

  test("a refused key turns the client off with one error that does not hold the key", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, sent } = makeClient({}, [
      { status: 403, body: { error: { code: "key_disabled", message: "The key is disabled." } } },
    ]);
    client.captureMessage("one");
    await sentEvents(client, sent);
    client.captureMessage("two");
    await client.flush(500);
    expect(sent).toHaveLength(1);
    expect(client.enabled).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    const line = String(error.mock.calls[0]![0]);
    expect(line).toContain("403 key_disabled");
    expect(line).toContain("Turn the key on");
    expect(line).not.toContain(KEYS.server);
  });

  test("413 splits the batch one time", async () => {
    const { client, sent } = makeClient({}, [
      { status: 413, body: { error: { code: "body_too_large" } } },
    ]);
    for (let n = 0; n < 4; n++) client.captureMessage(`message ${n}`);
    await sentEvents(client, sent);
    expect(sent.map((request) => request.batch.items.length)).toEqual([4, 2, 2]);
  });

  test("a 503 is retried with the same ids", async () => {
    const { client, sent } = makeClient({}, [{ status: 503, headers: { "retry-after": "0" } }]);
    client.captureMessage("retry");
    await sentEvents(client, sent);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.batch.items[0]!.id).toBe(sent[0]!.batch.items[0]!.id);
  });

  test("a network error never throws into the app", async () => {
    // The first retry comes after the flush.
    vi.spyOn(Math, "random").mockReturnValue(0.9);
    const { client } = makeClient({}, [new TypeError("fetch failed")]);
    expect(() => client.captureMessage("offline")).not.toThrow();
    expect(await client.flush(50)).toBe(false);
  });
});

describe("the URL rule", () => {
  test.each([
    ["https://errors.example.com", true],
    ["http://localhost:8000", true],
    ["http://mothtrap:8000", true],
    ["http://mothtrap.internal", true],
    ["http://host.docker.internal", true],
    ["http://app.test", true],
    ["http://172.18.0.5:8000", true],
    ["http://10.1.2.3", true],
    ["http://192.168.1.10", true],
    ["http://127.0.0.1:8787", true],
    ["http://[::1]:8000", true],
    ["http://[fd00::5]:8000", true],
    ["http://[::ffff:127.0.0.1]", true],
    ["http://errors.example.com", false],
    ["http://169.254.169.254", false],
    ["http://[fe80::1]", false],
    ["http://8.8.8.8", false],
    ["http://172.32.0.1", false],
    ["http://mothtrap.", false],
    ["https://user:secret@errors.example.com", false],
    ["not a url", false],
  ])("%s is %s", (url, ok) => {
    expect(urlProblem(url) === undefined).toBe(ok);
  });

  test("isInternalHost reads the name only", () => {
    expect(isInternalHost("localhost")).toBe(true);
    expect(isInternalHost("example.com")).toBe(false);
  });
});
