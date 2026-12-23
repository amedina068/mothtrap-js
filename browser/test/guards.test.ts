// The SDK has flags that stop it from capturing its own work: inHook, busy,
// leaving and the flag of the console breadcrumbs. Each flag must go off again
// after a fault. If one stays on, the SDK is silent until the page closes.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeClient } from "./helpers";

const rejections: unknown[] = [];
const onRejection = (reason: unknown) => rejections.push(reason);

beforeEach(() => {
  rejections.length = 0;
  process.on("unhandledRejection", onRejection);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  process.off("unhandledRejection", onRejection);
});

/** Fills the stack, then runs the function at each of the last 600 depths. */
function atEachDepth(run: () => void): void {
  let left = 600;
  const dive = (): void => {
    try {
      dive();
    } catch {
      // The stack is full.
    }
    if (left-- <= 0) return;
    try {
      run();
    } catch {
      // The call itself has no stack.
    }
  };
  dive();
}

const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** True when a new message still arrives. */
async function alive({ client, sent }: ReturnType<typeof makeClient>): Promise<boolean> {
  await wait();
  client.captureMessage("alive");
  client.transport.flushQueue();
  await wait();
  const items = sent.flatMap((request) => request.batch.items);
  return items.some((item) => item.data.message?.formatted === "alive");
}

const big = { maxQueueSize: 100_000, maxEventsPerPage: 100_000 };

describe("a full stack leaves no flag on", () => {
  test("the send of the queue", async () => {
    const made = makeClient(big);
    made.client.captureMessage("first");
    atEachDepth(() => made.client.transport.flushQueue());
    expect(await alive(made)).toBe(true);
    expect(rejections).toEqual([]);
  });

  test("the send when the page goes away", async () => {
    const made = makeClient(big);
    made.client.captureMessage("first");
    atEachDepth(() => made.client.transport.flushQueue(true));
    await wait();
    made.client.captureMessage("the last event");
    made.client.transport.flushQueue(true);
    await wait();
    const items = made.sent.flatMap((request) => request.batch.items);
    expect(items.at(-1)?.data.message?.formatted).toBe("the last event");
    expect(rejections).toEqual([]);
  });

  test("captures, breadcrumbs and their hooks", async () => {
    const made = makeClient({
      ...big,
      beforeSend: (event) => event,
      beforeBreadcrumb: (breadcrumb) => breadcrumb,
    });
    atEachDepth(() => made.client.addBreadcrumb({ message: "a" }));
    atEachDepth(() => made.client.captureMessage("b"));
    atEachDepth(() => made.client.captureException(new Error("c")));
    expect(await alive(made)).toBe(true);
    expect(rejections).toEqual([]);
  });

  test("an error that the SDK had no stack to send is sent from a higher frame", async () => {
    const made = makeClient(big);
    const seen: Error[] = [];
    let overflow = 0;
    const dive = (depth: number): void => {
      try {
        dive(depth + 1);
      } catch (error) {
        overflow++;
        // The app captures the error in each frame, and the SDK sends it one time.
        made.client.captureException(error);
        seen.push(error as Error);
        throw error;
      }
    };
    expect(() => dive(0)).toThrow(RangeError);
    made.client.transport.flushQueue();
    await wait();
    const items = made.sent.flatMap((request) => request.batch.items);
    expect(overflow).toBeGreaterThan(100);
    expect(items.map((item) => item.data.exceptions?.[0]?.type)).toContain("RangeError");
  });
});

describe("a fault of a hook leaves no flag on", () => {
  test("a throw in beforeSend and in beforeBreadcrumb", async () => {
    let bad = true;
    const fail = <T>(value: T): T => {
      if (bad) throw new Error("hook");
      return value;
    };
    const made = makeClient({ beforeSend: fail, beforeBreadcrumb: fail });
    made.client.addBreadcrumb({ message: "lost" });
    made.client.captureMessage("lost");
    bad = false;
    made.client.addBreadcrumb({ message: "kept" });
    expect(await alive(made)).toBe(true);
    const items = made.sent.flatMap((request) => request.batch.items);
    expect(items.at(-1)?.data.breadcrumbs?.map((crumb) => crumb.message)).toEqual(["kept"]);
  });

  test("a task that starts in a hook can capture", async () => {
    const late: (string | undefined)[] = [];
    const made = makeClient({
      beforeSend: (event) => {
        if (event.message?.formatted !== "first") return event;
        const capture = (name: string) => () => late.push(made.client.captureMessage(name));
        void Promise.resolve().then(capture("microtask"));
        setTimeout(capture("timer"), 1);
        return event;
      },
    });
    made.client.captureMessage("first");
    await wait();
    expect(late).toEqual([expect.any(String), expect.any(String)]);
  });
});

test("each console call makes a breadcrumb, also after a value that throws", async () => {
  const made = makeClient({ breadcrumbs: { console: true } });
  made.client.install();
  const hostile = Object.create(Error.prototype, {
    name: {
      get() {
        throw new Error("hostile");
      },
    },
  });
  for (const value of ["one", hostile, "two", "three"]) console.error(value);
  expect(await alive(made)).toBe(true);
  await made.client.close(0);
  const [item] = made.sent.flatMap((request) => request.batch.items);
  const messages = item!.data.breadcrumbs!.map((crumb) => crumb.message);
  expect(messages).toEqual(expect.arrayContaining(["one", "two", "three"]));
});
