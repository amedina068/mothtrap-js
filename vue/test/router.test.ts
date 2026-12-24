import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createApp, defineComponent, h } from "vue";
import { createMemoryHistory, createRouter, RouterLink, RouterView } from "vue-router";
import { fakeFetch } from "../../browser/test/helpers";
import { captureException, captureMessage, close, createMothtrap, getClient } from "../src/index";

const page = defineComponent({ render: () => h("p", "page") });
const lost = "Failed to fetch dynamically imported module: https://shop.example/Lazy-1a2b.js";

let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  await close(0);
});

async function start(options: { logErrors?: boolean } = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: page },
      { path: "/orders/:id", component: page },
      { path: "/lazy", component: () => Promise.reject(new TypeError(lost)) },
      {
        path: "/guard",
        component: page,
        beforeEnter: () => {
          throw new Error("guard failed");
        },
      },
      { path: "/old", redirect: "/orders/1" },
      { path: "/login", component: page, beforeEnter: () => "/orders/2" },
      { path: "/stop", component: page, beforeEnter: () => false },
      {
        path: "/slow",
        component: page,
        beforeEnter: () => new Promise((resolve) => setTimeout(resolve, 20)),
      },
    ],
  });
  const fake = fakeFetch();
  const app = createApp(
    defineComponent({ render: () => [h(RouterLink, { to: "/lazy" }), h(RouterView)] }),
  );
  app.use(router);
  app.use(
    createMothtrap({
      url: "https://errors.example.com",
      key: "mtp_fedcba9876543210fedcba9876543210",
      fetch: fake.fetch,
      breadcrumbs: false,
      router,
      ...options,
    }),
  );
  await router.push("/");
  const root = document.createElement("div");
  app.mount(root);
  const events = async () => {
    await getClient()?.flush(1000);
    return fake.sent.flatMap((request) => request.batch.items.map((item) => item.data));
  };
  return { router, root, events };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("the option router", () => {
  test("a lazy route that does not load arrives, also from a RouterLink", async () => {
    const { root, events } = await start();
    root.querySelector("a")!.click();
    await settle();
    const list = await events();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      transaction: "/",
      exceptions: [
        { type: "TypeError", message: lost, mechanism: { type: "vue.router", handled: false } },
      ],
      contexts: { navigation: { from: "/", to: "/lazy" } },
    });
    // vue-router logs nothing when it has an onError handler.
    expect(error).toHaveBeenCalledTimes(1);
  });

  test("a guard that throws arrives one time, also when the app reports it", async () => {
    const { router, events } = await start({ logErrors: false });
    const own = vi.fn((failure: unknown) => void captureException(failure));
    router.onError(own);
    await router.push("/guard").catch((failure) => captureException(failure));
    expect(own).toHaveBeenCalledTimes(1);
    expect((await events()).map((event) => event.exceptions?.[0]?.message)).toEqual([
      "guard failed",
    ]);
    expect(error).not.toHaveBeenCalled();
  });

  test("a redirect and an aborted, cancelled or repeated navigation send nothing", async () => {
    const { router, events } = await start();
    await router.push("/old");
    await router.push("/login");
    await router.push("/login");
    await router.push("/stop");
    await Promise.all([router.push("/slow"), router.push("/orders/3")]);
    expect(router.currentRoute.value.path).toBe("/orders/3");
    expect(await events()).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  test("the transaction is the path template of the page", async () => {
    const { router, events } = await start();
    await router.push("/orders/145?token=x");
    captureMessage("one");
    await router.push("/stop");
    captureMessage("two");
    await router.push("/nothing");
    captureMessage("three");
    expect((await events()).map((event) => event.transaction)).toEqual([
      "/orders/:id",
      "/orders/:id",
      undefined,
    ]);
  });

  test("a fault of the SDK does not change the navigation of the app", async () => {
    const handlers: { [name: string]: (...args: any[]) => unknown } = {};
    const router = {
      onError: (run: (...args: any[]) => unknown) => {
        handlers.error = run;
        return () => {};
      },
      afterEach: (run: (...args: any[]) => unknown) => {
        handlers.after = run;
        return () => {};
      },
    };
    const options = { url: "https://errors.example.com", key: `mtp_${"ab".repeat(16)}` };
    createApp(page).use(createMothtrap({ ...options, fetch: fakeFetch().fetch, router }));
    const bad = new Proxy(
      {},
      {
        get: () => {
          throw new Error("fault");
        },
      },
    );
    error.mockImplementation(() => {
      throw new Error("fault of the console");
    });
    expect(() => handlers.after!(bad, bad)).not.toThrow();
    expect(() => handlers.error!(new Error("guard"), bad, bad)).not.toThrow();
  });

  test("after close, vue-router logs its errors again", async () => {
    // With logErrors: false, only vue-router can write the line.
    const { router } = await start({ logErrors: false });
    await router.push("/guard").catch(() => undefined);
    expect(error).not.toHaveBeenCalled();
    await close(0);
    await router.push("/guard").catch(() => undefined);
    expect(error).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["the router of Inertia", { on: () => () => {}, visit: () => {} }],
    ["a text", "router"],
  ])("%s gives one line, and the app still mounts and reports", async (_, wrong) => {
    const fake = fakeFetch();
    const app = createApp({
      setup: () => {
        throw new Error("component");
      },
    });
    const url = "https://errors.example.com";
    const key = "mtp_fedcba9876543210fedcba9876543210";
    const options = { url, key, fetch: fake.fetch, breadcrumbs: false, logErrors: false };
    app.use(createMothtrap({ ...options, router: wrong as never }));
    app.mount(document.createElement("div"));
    await getClient()?.flush(1000);
    const items = fake.sent.flatMap((request) => request.batch.items);
    expect(items.map((item) => item.data.exceptions?.[0]?.message)).toEqual(["component"]);
    expect(error.mock.calls).toEqual([[expect.stringContaining("createRouter()")]]);
  });
});
