// A fault of the app must not leave the SDK silent until the process ends.
// The flags of the SDK are fields of the client, not values of an
// AsyncLocalStorage. Thus a task that starts in a hook does not inherit them.
import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NodeClient } from "../src/client";
import type { NodeOptions } from "../src/types";
import { KEYS } from "./helpers";

const rejections: unknown[] = [];
const onRejection = (reason: unknown) => rejections.push(reason);
beforeEach(() => {
  rejections.length = 0;
  process.on("unhandledRejection", onRejection);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  process.off("unhandledRejection", onRejection);
});

const wait = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

function makeClient(options: NodeOptions = {}) {
  const sent: string[] = [];
  const client = new NodeClient({
    url: "http://127.0.0.1:1",
    key: KEYS.server,
    globalHandlers: false,
    compress: false,
    maxQueueSize: 100_000,
    fetch: async (_url, init) => {
      const batch = JSON.parse(String(init?.body)) as {
        items: { data: { message?: { formatted: string }; exceptions?: { type: string }[] } }[];
      };
      for (const { data } of batch.items) {
        sent.push(data.message?.formatted ?? data.exceptions?.[0]?.type ?? "");
      }
      return Response.json({ accepted: 1, rejected: 0, items: [] }, { status: 202 });
    },
    ...options,
  });
  return { client, sent };
}

describe("a full stack", () => {
  test("a capture at each depth leaves the SDK and the process alive", async () => {
    const { client, sent } = makeClient({ beforeSend: (event) => event });
    let left = 600;
    const dive = (): void => {
      try {
        dive();
      } catch {
        // The stack is full.
      }
      if (left-- <= 0) return;
      for (const run of [
        () => client.captureMessage("deep"),
        () => client.withScope(() => client.captureException(new Error("deep"))),
      ]) {
        try {
          run();
        } catch {
          // The call itself has no stack.
        }
      }
    };
    dive();
    await wait();
    client.captureMessage("alive");
    expect(await client.flush(2000)).toBe(true);
    expect(sent).toContain("alive");
    expect(rejections).toEqual([]);
  });

  test("the SDK sends a stack overflow that the app captures in each frame", async () => {
    const { client, sent } = makeClient();
    const dive = (): void => {
      try {
        dive();
      } catch (error) {
        client.captureException(error);
        throw error;
      }
    };
    expect(dive).toThrow(RangeError);
    await client.flush(2000);
    expect(sent).toContain("RangeError");
  });
});

test("after the flush of beforeExit, a live process gets its retries again", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const statuses = [202, 503, 202];
  const fetch = vi.fn(async () => {
    const status = statuses.shift() ?? 202;
    return Response.json({ accepted: 1, rejected: 0, items: [] }, { status });
  });
  const { client } = makeClient({ fetch });
  client.captureMessage("one");
  await client.finish(1000);
  client.captureMessage("two");
  expect(await client.flush(2000)).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(3);
  vi.restoreAllMocks();
});

describe("a task that starts in a hook", () => {
  test("it can capture, also in an AsyncLocalStorage of the app and in a scope", async () => {
    const storage = new AsyncLocalStorage<string>();
    const start = (name: string) => {
      void Promise.resolve().then(() => client.captureMessage(`${name} microtask`));
      setImmediate(() => client.captureMessage(`${name} immediate`));
      setTimeout(() => client.captureMessage(`${name} timer`), 1);
    };
    const { client, sent } = makeClient({
      beforeSend: (event) => {
        if (event.message?.formatted === "first") start("send");
        return event;
      },
      beforeBreadcrumb: (breadcrumb) => {
        start("breadcrumb");
        return breadcrumb;
      },
    });
    storage.run("app", () =>
      client.withScope(() => {
        client.addBreadcrumb({ message: "one" });
        client.captureMessage("first");
      }),
    );
    await wait();
    await client.flush(2000);
    expect(sent.sort()).toEqual(
      ["breadcrumb", "send"]
        .flatMap((name) => ["immediate", "microtask", "timer"].map((kind) => `${name} ${kind}`))
        .concat("first")
        .sort(),
    );
  });

  test("a throw in a hook leaves the SDK alive", async () => {
    let bad = true;
    const { client, sent } = makeClient({
      beforeSend: (event) => {
        if (bad) throw new RangeError("Maximum call stack size exceeded");
        return event;
      },
    });
    client.captureMessage("lost");
    bad = false;
    client.captureMessage("alive");
    await client.flush(2000);
    expect(sent).toEqual(["alive"]);
  });
});
