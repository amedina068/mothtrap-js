// An option with a wrong type never turns the SDK off.
import { afterEach, beforeEach, describe, expect, type Mock, test, vi } from "vitest";
import * as sdk from "../src/index";
import type { Options } from "../src/types";
import { fakeFetch, KEYS, sentEvents } from "./helpers";

let error: Mock;
beforeEach(() => {
  for (const name of ["log", "warn"] as const) vi.spyOn(console, name).mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {}) as Mock;
});
afterEach(() => sdk.close(0));

const VALUES: [string, unknown][] = [
  ["a text", "text"],
  ["an empty text", ""],
  // A count or a time of this size is also a usual value of its option.
  ["a number", 100_000],
  ["null", null],
  ["an object", { a: 1 }],
  ["an array", ["text"]],
  ["true", true],
];
const OPTIONS = [
  ...["environment", "release", "dist", "sampleRate", "beforeSend", "beforeBreadcrumb"],
  ...["ignoreErrors", "ignoreTransactions", "allowUrls", "denyUrls", "defaultIgnores", "minLevel"],
  ...["debug", "tags", "sendErrorProperties", "stackTraceLimit", "maxBreadcrumbs", "sendUserIp"],
  ...["sendUserEmail", "sendUserName", "enabled", "timeout", "outagePause", "maxQueueSize"],
  ...["maxQueueBytes", "scrub", "scrubAllow", "fetch", "sdk", "maxEventsPerPage"],
  ...["globalHandlers", "breadcrumbs"],
];
const BREADCRUMBS = ["console", "fetch", "xhr", "navigation", "clicks", "urlQuery"];

async function works(options: object) {
  const fake = fakeFetch();
  // For the option fetch, the SDK uses the fetch of the page.
  vi.spyOn(globalThis, "fetch").mockImplementation(fake.fetch);
  const client = sdk.init({
    ...{ url: "https://errors.example.com", key: KEYS.browser, fetch: fake.fetch },
    ...options,
  } as Options) as sdk.Client;
  expect(client).toBeDefined();
  console.warn("a", { b: 1 });
  client.setUser({ id: 1, plan: "pro" });
  for (let i = 0; i < 120; i++) client.addBreadcrumb({ message: "mine" });
  client.captureMessage("one");
  const error = new Error("two");
  error.stack = "Error: two\n    at f (https://shop.test/text/app.js:1:2)";
  client.captureException(error);
  // fakeFetch also makes sure that the events match the schema of the protocol.
  const events = await sentEvents(client, fake.sent);
  expect(events.map((event) => event.message?.formatted ?? "two")).toEqual(["one", "two"]);
  expect(events[0]?.breadcrumbs?.length).toBeLessThanOrEqual(100);
}

describe.each(VALUES)("%s", (_, value) => {
  // This text is a pattern that matches the URL of the test.
  const names = OPTIONS.filter((name) => name !== "denyUrls" || !String(value).includes("text"));
  test.each(names)("as %s", (name) => works({ [name]: value }));
  test.each(BREADCRUMBS)("as breadcrumbs.%s", (name) => works({ breadcrumbs: { [name]: value } }));
});

test("a hook that is not a function writes one line", () => {
  sdk.init({
    ...{ url: "https://errors.example.com", key: KEYS.browser, fetch: fakeFetch().fetch },
    ...({ beforeSend: "x", beforeBreadcrumb: {} } as object),
  });
  expect(error.mock.calls).toEqual([
    ["[mothtrap] The SDK ignores beforeSend, because it is not a function."],
    ["[mothtrap] The SDK ignores beforeBreadcrumb, because it is not a function."],
  ]);
});

test("the url can be an object URL", async () => {
  await works({ url: new URL("https://errors.example.com") });
});
