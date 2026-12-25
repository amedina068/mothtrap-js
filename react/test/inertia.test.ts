import { readFileSync } from "node:fs";
import { router } from "@inertiajs/react";
import { afterEach, describe, expect, test } from "vitest";
import { fakeFetch } from "../../browser/test/helpers";
import { captureMessage, close, getClient, init } from "../src/index";
import { instrumentInertia } from "../src/inertia";

const KEY = "mtp_fedcba9876543210fedcba9876543210";
let stop: (() => void) | undefined;

afterEach(async () => {
  stop?.();
  stop = undefined;
  await close(0);
});

function start(sendUserIp = false) {
  const fake = fakeFetch();
  init({
    url: "https://errors.example.com",
    sendUserIp,
    key: KEY,
    fetch: fake.fetch,
    breadcrumbs: { console: false, fetch: false, xhr: false, navigation: false, clicks: false },
  });
  return fake.sent;
}

function fire(type: string, detail: unknown) {
  document.dispatchEvent(new CustomEvent(`inertia:${type}`, { detail, cancelable: true }));
}

async function lastEvent(sent: ReturnType<typeof start>) {
  captureMessage("check");
  await getClient()?.flush(1000);
  return sent.at(-1)!.batch.items.at(-1)!.data;
}

describe("instrumentInertia with the Inertia router", () => {
  test("a visit adds a breadcrumb, sets the transaction and the user", async () => {
    const sent = start();
    stop = instrumentInertia(router, {
      user: (page) => (page.props.auth?.user ? { id: page.props.auth.user.id } : null),
    });
    fire("navigate", { page: { component: "Shop/Index", url: "/shop?page=2", props: {} } });
    fire("navigate", {
      page: {
        component: "Checkout/Show",
        url: "/checkout/77?token=x#pay",
        props: { auth: { user: { id: 42, email: "a@b.c" } } },
      },
    });
    const event = await lastEvent(sent);
    expect(event.breadcrumbs?.map((b) => [b.category, b.data])).toEqual([
      ["inertia.navigate", { to: "/shop", component: "Shop/Index" }],
      ["inertia.navigate", { from: "/shop", to: "/checkout/77", component: "Checkout/Show" }],
    ]);
    expect(event.transaction).toBe("Checkout/Show");
    expect(event.user).toEqual({ id: "42" });
  });

  test("a page with no user clears the user", async () => {
    const sent = start();
    stop = instrumentInertia(router, { user: (page) => page.props.auth?.user ?? null });
    fire("navigate", { page: { component: "A", url: "/a", props: { auth: { user: { id: 1 } } } } });
    fire("navigate", { page: { component: "Login", url: "/login", props: { auth: {} } } });
    expect((await lastEvent(sent)).user).toBeUndefined();
  });

  test("a guest, a login and a logout keep the address", async () => {
    const sent = start(true);
    stop = instrumentInertia(router, { user: (page) => page.props.auth?.user ?? null });
    const visit = async (user?: object) => {
      fire("navigate", { page: { component: "A", url: "/a", props: { auth: { user } } } });
      return (await lastEvent(sent)).user;
    };
    expect(await visit()).toEqual({ infer_ip: true });
    expect(await visit({ id: 1 })).toEqual({ id: "1", infer_ip: true });
    expect(await visit()).toEqual({ infer_ip: true });
  });

  test("each field that the function returns goes out, also with no id", async () => {
    const sent = start();
    stop = instrumentInertia(router, { user: ({ props }) => props.auth.user });
    const visit = (user: unknown) =>
      fire("navigate", { page: { component: "A", url: "/a", props: { auth: { user } } } });
    visit({ id: 1, email: "a@b.c", phone: "555", api_token: "x" });
    expect((await lastEvent(sent)).user).toEqual({
      ...{ id: "1", email: "a@b.c", data: { phone: "555", api_token: "[Filtered]" } },
    });
    visit({ email: "a@b.c" });
    expect((await lastEvent(sent)).user).toEqual({ email: "a@b.c" });
  });

  test("if the function throws, the user of the page before does not stay", async () => {
    const sent = start();
    stop = instrumentInertia(router, { user: ({ props }) => props.auth.user });
    fire("navigate", { page: { component: "A", url: "/a", props: { auth: { user: { id: 1 } } } } });
    fire("navigate", { page: { component: "B", url: "/b", props: {} } });
    expect(await lastEvent(sent)).not.toHaveProperty("user");
  });

  test("transaction false keeps the transaction", async () => {
    const sent = start();
    stop = instrumentInertia(router, { transaction: false });
    fire("navigate", { page: { component: "A", url: "/a", props: {} } });
    expect((await lastEvent(sent)).transaction).toBeUndefined();
  });

  test("an HTTP exception and a network error add error breadcrumbs", async () => {
    const sent = start();
    stop = instrumentInertia(router);
    fire("httpException", { response: { status: 500 } });
    fire("networkError", { error: new Error("offline") });
    fire("invalid", { response: { status: 419 } });
    fire("exception", { exception: new Error("old api") });
    const event = await lastEvent(sent);
    expect(
      event.breadcrumbs?.map((b) => [b.category, b.level, b.data?.status_code ?? b.message]),
    ).toEqual([
      ["inertia.invalid", "error", 500],
      ["inertia.exception", "error", "offline"],
      ["inertia.invalid", "error", 419],
      ["inertia.exception", "error", "old api"],
    ]);
  });

  test("the exception message has no query, fragment or user info in its URLs (J13)", async () => {
    const sent = start();
    stop = instrumentInertia(router);
    fire("exception", {
      exception: new Error(
        "Request to https://user:pw@shop.example/reset?token=SECRET#frag failed. See http://x.example/a?b=c",
      ),
    });
    const event = await lastEvent(sent);
    expect(event.breadcrumbs?.[0]?.message).toBe(
      "Request to https://shop.example/reset failed. See http://x.example/a",
    );
  });

  test("the returned function removes the listeners", async () => {
    const sent = start();
    instrumentInertia(router)();
    fire("navigate", { page: { component: "A", url: "/a", props: {} } });
    expect((await lastEvent(sent)).breadcrumbs).toBeUndefined();
  });

  test("a visit never fails because of the helper", () => {
    start();
    stop = instrumentInertia(router, {
      user: () => {
        throw new Error("bad resolver");
      },
    });
    expect(() =>
      fire("navigate", { page: { component: "A", url: "/a", props: {} } }),
    ).not.toThrow();
  });
});

test("a router with no on function gives a no-op", () => {
  expect(instrumentInertia({} as never)()).toBeUndefined();
});

test("the helper is the same file as the helper of @mothtrap/vue", () => {
  // The helper uses only the Inertia router, so both packages ship one copy of
  // the code. Change both files together.
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  expect(read("../src/inertia.ts")).toBe(read("../../vue/src/inertia.ts"));
});
