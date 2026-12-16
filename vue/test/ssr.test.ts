// @vitest-environment node
import { createInertiaApp } from "@inertiajs/vue3";
import { expect, test } from "vitest";
import { createSSRApp, defineComponent, h, type Plugin } from "vue";
import { renderToString } from "vue/server-renderer";
import { createRustybar, getClient } from "../src/index";
import { instrumentInertia } from "../src/inertia";

const options = { url: "https://errors.example.com", key: "rbp_fedcba9876543210fedcba9876543210" };

const Checkout = defineComponent({
  name: "Checkout",
  props: { order: Number },
  setup: (props) => () => h("h1", `Checkout ${props.order}`),
});

test("the plugin installs nothing on the server", async () => {
  expect(typeof window).toBe("undefined");
  const app = createSSRApp(Checkout, { order: 7 });
  app.use(createRustybar(options));
  expect(app.config.errorHandler).toBeUndefined();
  expect(await renderToString(app)).toContain("Checkout 7");
  expect(getClient()).toBeUndefined();
});

test("an Inertia SSR render with the plugin does not throw", async () => {
  // The types of createInertiaApp change between Inertia versions. The test uses the runtime API.
  const create = createInertiaApp as unknown as (
    options: Record<string, unknown>,
  ) => Promise<{ body: string }>;
  const { body } = await create({
    page: { component: "Checkout", props: { order: 7 }, url: "/checkout/7", version: "1" } as never,
    render: renderToString,
    resolve: () => Checkout,
    setup({ App, props, plugin }: { App: never; props: never; plugin: Plugin }) {
      const app = createSSRApp({ render: () => h(App, props) }).use(plugin);
      app.use(createRustybar(options));
      return app;
    },
  });
  expect(body).toContain("Checkout 7");
});

test("instrumentInertia does nothing on the server", () => {
  const stop = instrumentInertia({
    on: () => {
      throw new Error("must not be called");
    },
  });
  expect(stop()).toBeUndefined();
});
