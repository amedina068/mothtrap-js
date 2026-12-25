import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createApp,
  defineComponent,
  h,
  nextTick,
  type Plugin,
  reactive,
  ref,
  version as vueVersion,
  watch,
} from "vue";
import { fakeFetch } from "../../browser/test/helpers";
import {
  addBreadcrumb,
  captureException,
  captureMessage,
  close,
  componentName,
  createMothtrap,
  getClient,
  init,
  setUser,
  type VueOptions,
} from "../src/index";
import { SDK_VERSION } from "../src/version";

const KEY = "mtp_fedcba9876543210fedcba9876543210";

afterEach(async () => {
  await close(0);
});

function setup(options: Partial<VueOptions> = {}) {
  const fake = fakeFetch();
  const plugin = createMothtrap({
    url: "https://errors.example.com",
    key: KEY,
    fetch: fake.fetch,
    breadcrumbs: { console: false, fetch: false, xhr: false, navigation: false, clicks: false },
    ...options,
  });
  return { plugin, sent: fake.sent };
}

async function events(sent: ReturnType<typeof setup>["sent"]) {
  await getClient()?.flush(1000);
  return sent.flatMap((request) => request.batch.items.map((item) => item.data));
}

function mount(
  component: Parameters<typeof createApp>[0],
  { global }: { global: { plugins: Plugin[] } },
) {
  const app = createApp(component);
  for (const plugin of global.plugins) app.use(plugin);
  const root = document.createElement("div");
  document.body.append(root);
  app.mount(root);
  return root;
}

const CheckoutForm = defineComponent({
  name: "CheckoutForm",
  props: { orderId: Number, password: String },
  setup() {
    throw new Error("checkout failed");
  },
  render: () => h("form"),
});

const Page = defineComponent({
  name: "CheckoutPage",
  render: () => h(CheckoutForm, { orderId: 7, password: "hunter2" }),
});

describe("the reactivity of Vue", () => {
  test("a log of a reactive value in a render does not render again", async () => {
    const { plugin, sent } = setup({
      breadcrumbs: { fetch: false, xhr: false, navigation: false, clicks: false },
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const state = reactive({ items: [{ price: 1 }], count: 0 });
    const total = ref({ sum: 5 });
    let renders = 0;
    const List = defineComponent({
      name: "LogList",
      render() {
        renders++;
        console.warn("state", state, total, this);
        return h("p");
      },
    });
    mount(List, { global: { plugins: [plugin] } });
    state.items[0]!.price = 2;
    state.items.push({ price: 3 });
    state.count++;
    total.value.sum = 6;
    await nextTick();
    expect(renders).toBe(1);
    captureMessage("x");
    const [event] = await events(sent);
    const message = event!.breadcrumbs?.[0]?.message;
    expect(message).toContain('{"items":[{"price":1}],"count":0}');
    expect(message).toContain('{"sum":5}');
    expect(message).toContain("[Vue component]");
  });
});

describe("the error handler", () => {
  test("an error in a component makes an event with the component context", async () => {
    const { plugin, sent } = setup();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mount(Page, { global: { plugins: [plugin] } });
    const [event] = await events(sent);
    expect(event.exceptions?.[0]).toMatchObject({
      type: "Error",
      message: "checkout failed",
      mechanism: { type: "vue.error_handler", handled: false },
    });
    expect(event.contexts?.framework).toEqual({
      name: "vue",
      version: vueVersion,
      component: "CheckoutForm",
      lifecycle: "setup function",
      parents: ["CheckoutPage"],
    });
    expect(sent[0].batch.sdk).toEqual({
      name: "mothtrap.javascript.vue",
      version: SDK_VERSION,
      integrations: ["vue.error_handler"],
      packages: [
        { name: "npm:@mothtrap/vue", version: SDK_VERSION },
        { name: "npm:@mothtrap/browser", version: SDK_VERSION },
      ],
    });
    expect(error).toHaveBeenCalledTimes(1);
  });

  test("the previous errorHandler of the app still runs, and the plugin does not log", async () => {
    const { plugin, sent } = setup();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const previous = vi.fn();
    const app = createApp(Page);
    app.config.errorHandler = previous;
    app.use(plugin);
    app.mount(document.createElement("div"));
    expect(previous).toHaveBeenCalledTimes(1);
    expect(previous.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(previous.mock.calls[0][2]).toBe("setup function");
    expect(error).not.toHaveBeenCalled();
    expect(await events(sent)).toHaveLength(1);
    app.unmount();
  });

  test("logErrors false keeps the console quiet", async () => {
    const { plugin, sent } = setup({ logErrors: false });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mount(Page, { global: { plugins: [plugin] } });
    expect(error).not.toHaveBeenCalled();
    expect(await events(sent)).toHaveLength(1);
  });

  test("props are off by default and on with attachProps", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const first = setup();
    mount(Page, { global: { plugins: [first.plugin] } });
    expect((await events(first.sent))[0].contexts?.framework).not.toHaveProperty("props");
    await close(0);

    const second = setup({ attachProps: true });
    mount(Page, { global: { plugins: [second.plugin] } });
    expect((await events(second.sent))[0].contexts?.framework?.props).toEqual({
      orderId: 7,
      password: "[Filtered]",
    });
  });

  test("errors in a hook and in an event handler give their lifecycle", async () => {
    const { plugin, sent } = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const Button = defineComponent({
      name: "PayButton",
      mounted() {
        throw new Error("mounted failed");
      },
      render() {
        return h("button", {
          onClick: () => {
            throw new Error("click failed");
          },
        });
      },
    });
    const root = mount(Button, { global: { plugins: [plugin] } });
    root.querySelector("button")!.click();
    const list = await events(sent);
    expect(list.map((e) => e.exceptions?.[0].message)).toEqual(["mounted failed", "click failed"]);
    expect(list.map((e) => e.contexts?.framework?.lifecycle)).toEqual([
      "mounted hook",
      "native event handler",
    ]);
  });

  test("enabled false installs nothing", () => {
    const { plugin } = setup({ enabled: false });
    const app = createApp(Page);
    app.use(plugin);
    expect(app.config.errorHandler).toBeUndefined();
    expect(getClient()).toBeUndefined();
  });

  test("the browser API is re-exported", async () => {
    const { plugin, sent } = setup();
    createApp(defineComponent({ render: () => h("p") })).use(plugin);
    captureMessage("from the vue package");
    expect((await events(sent))[0].message).toEqual({ formatted: "from the vue package" });
  });
});

describe("the client of an early init", () => {
  const quiet = { console: false, fetch: false, xhr: false, navigation: false, clicks: false };
  const early = () => {
    const fake = fakeFetch();
    const client = init({
      sendUserIp: false,
      ...{ url: "https://errors.example.com", key: KEY, fetch: fake.fetch, breadcrumbs: quiet },
    });
    return { client, sent: fake.sent };
  };

  test.each([undefined, {}, { logErrors: false }, { url: undefined, key: undefined }])(
    "createMothtrap(%o) keeps the client, the user and the breadcrumbs",
    async (options) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { client, sent } = early();
      setUser({ id: 7, email: "a@b.c" });
      addBreadcrumb({ message: "before the app" });
      captureException(new Error("before setup"));
      mount(Page, { global: { plugins: [createMothtrap(options as never)] } });
      expect(getClient()).toBe(client);
      const list = await events(sent);
      expect(list.map((event) => event.exceptions?.[0]?.message)).toEqual([
        "before setup",
        "checkout failed",
      ]);
      for (const event of list) {
        expect(event.user).toEqual({ id: "7", email: "a@b.c" });
        expect(event.breadcrumbs).toMatchObject([{ message: "before the app" }]);
      }
      expect(list[1]!.contexts?.framework).toMatchObject({ component: "CheckoutForm" });
      expect(sent[0]!.batch.sdk).toMatchObject({ name: "mothtrap.javascript.vue" });
    },
  );
  test("an option for init writes one line, and the client stays", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = early();
    createApp(Page).use(createMothtrap({ sampleRate: 0, attachProps: true } as never));
    expect(getClient()).toBe(client);
    expect(error.mock.calls).toEqual([
      ["[mothtrap] createMothtrap ignored sampleRate. Give these options to init()."],
    ]);
  });
  test("a url and a key start a new client, as before", () => {
    const { client } = early();
    createApp(Page).use(setup().plugin);
    expect(getClient()).toBeDefined();
    expect(getClient()).not.toBe(client);
  });
  test("after init with enabled: false, the plugin installs nothing and writes nothing", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    init({ url: "https://errors.example.com", key: KEY, enabled: false });
    const app = createApp(Page).use(createMothtrap());
    expect(app.config.errorHandler).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });
  test("with no init and no options, the console has one line", async () => {
    vi.resetModules();
    const fresh = await import("../src/index");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    createApp(Page).use(fresh.createMothtrap());
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]![0]).toContain("it has no URL or no key");
  });
});

describe("componentName", () => {
  test("it reads name, then __name, then the file name", () => {
    const make = (options: Record<string, unknown>) =>
      ({ $options: options, $root: null }) as never;
    expect(componentName(make({ name: "A", __name: "B" }))).toBe("A");
    expect(componentName(make({ __name: "B", __file: "/src/C.vue" }))).toBe("B");
    expect(componentName(make({ __file: "/src/pages/Checkout.vue" }))).toBe("Checkout");
    expect(componentName(make({}))).toBe("Anonymous");
    expect(componentName(null)).toBe("Anonymous");
    const root = { $options: {} } as { $options: object; $root?: unknown };
    root.$root = root;
    expect(componentName(root as never)).toBe("Root");
  });
});

test("the version constant is the version of package.json", async () => {
  const { readFileSync } = await import("node:fs");
  const pkg = JSON.parse(readFileSync(`${process.cwd()}/package.json`, "utf8"));
  expect(SDK_VERSION).toBe(pkg.version);
});

test("a guest, a login and a logout keep the address with the watch of the README", async () => {
  const fake = fakeFetch();
  init({
    ...{ url: "https://errors.example.com", key: KEY, fetch: fake.fetch },
    breadcrumbs: { console: false, fetch: false, xhr: false, navigation: false, clicks: false },
  });
  const auth = reactive<{ user: { id: number; username: string } | null }>({ user: null });
  const unwatch = watch(
    () => auth.user,
    (user) => setUser(user ? { id: user.id, username: user.username } : null),
    { immediate: true },
  );
  const seen = async () => {
    await nextTick();
    captureMessage("x");
    await getClient()?.flush(1000);
    return fake.sent.at(-1)!.batch.items.at(-1)!.data.user;
  };
  expect(await seen()).toEqual({ infer_ip: true });
  auth.user = { id: 1, username: "ana" };
  expect(await seen()).toEqual({ id: "1", username: "ana", infer_ip: true });
  auth.user = null;
  expect(await seen()).toEqual({ infer_ip: true });
  unwatch();
});
