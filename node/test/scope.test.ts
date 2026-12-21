import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, test } from "vitest";
import { makeClient, sentEvents } from "./helpers";

describe("withScope", () => {
  test("the breadcrumbs, the user and the tags of one task do not leak into another task", async () => {
    const { client, sent } = makeClient();
    client.addBreadcrumb({ message: "startup" });
    client.setTag("service", "api");
    const task = (name: string, wait: number) =>
      client.withScope(async () => {
        client.setUser({ id: name });
        client.setTag("task", name);
        client.addBreadcrumb({ message: `${name} step 1` });
        await sleep(wait);
        client.addBreadcrumb({ message: `${name} step 2` });
        await sleep(wait);
        client.captureMessage(`${name} failed`);
      });
    // The waits interleave the steps of the two tasks.
    await Promise.all([task("first", 5), task("second", 7)]);
    const events = await sentEvents(client, sent);
    const byName = Object.fromEntries(
      events.map((event) => [event.message!.formatted.split(" ")[0], event]),
    );
    expect(byName.first!.user).toEqual({ id: "first" });
    expect(byName.first!.tags).toEqual({ service: "api", task: "first" });
    expect(byName.first!.breadcrumbs!.map((crumb) => crumb.message)).toEqual([
      "startup",
      "first step 1",
      "first step 2",
    ]);
    expect(byName.second!.user).toEqual({ id: "second" });
    expect(byName.second!.breadcrumbs!.map((crumb) => crumb.message)).toEqual([
      "startup",
      "second step 1",
      "second step 2",
    ]);
  });

  test("the scope outside of the tasks does not change", async () => {
    const { client, sent } = makeClient();
    await client.withScope(async () => {
      client.setUser({ id: 1 });
      client.addBreadcrumb({ message: "inside" });
      await sleep(1);
    });
    client.captureMessage("outside");
    const [event] = await sentEvents(client, sent);
    expect(event!.user).toBeUndefined();
    expect(event!.breadcrumbs).toBeUndefined();
  });

  test("a nested scope gets a copy of the outer scope", async () => {
    const { client, sent } = makeClient();
    client.withScope(() => {
      client.setTag("outer", "yes");
      client.withScope(() => {
        client.setTag("inner", "yes");
        client.captureMessage("inner");
      });
      client.captureMessage("outer");
    });
    const [inner, outer] = await sentEvents(client, sent);
    expect(inner!.tags).toEqual({ outer: "yes", inner: "yes" });
    expect(outer!.tags).toEqual({ outer: "yes" });
  });

  test("the scope follows timers and promise callbacks", async () => {
    const { client, sent } = makeClient();
    await client.withScope(
      () =>
        new Promise<void>((resolve) => {
          client.setUser({ id: "timer" });
          setTimeout(() => {
            client.captureMessage("from a timer");
            resolve();
          }, 2);
        }),
    );
    const [event] = await sentEvents(client, sent);
    expect(event!.user).toEqual({ id: "timer" });
  });
});
