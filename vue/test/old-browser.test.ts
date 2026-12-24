// The README supports Safari 15.2. That browser does not have these methods.
import { afterAll, expect, test } from "vitest";
import { createApp, defineComponent, h } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { fakeFetch } from "../../browser/test/helpers";

const missing: [object, string][] = [
  [Object, "hasOwn"],
  [Array.prototype, "at"],
  [String.prototype, "at"],
  [Array.prototype, "findLast"],
  [Array.prototype, "toSorted"],
  [globalThis, "structuredClone"],
  [globalThis, "CompressionStream"],
];
const saved = missing.map(([owner, name]) => Object.getOwnPropertyDescriptor(owner, name));

// Vitest needs some of these methods. So a method is missing only for the
// source of the SDK, from its first line.
function hide() {
  for (const [index, [owner, name]] of missing.entries()) {
    const value = saved[index]?.value;
    const get = () => {
      const caller = new Error().stack?.split("\n")[2] ?? "";
      return /\/(core|browser|vue)\/src\//.test(caller) ? undefined : value;
    };
    Object.defineProperty(owner, name, { configurable: true, get });
  }
}
function restore() {
  for (const [index, [owner, name]] of missing.entries()) {
    const descriptor = saved[index];
    if (descriptor) Object.defineProperty(owner, name, descriptor);
    else Reflect.deleteProperty(owner, name);
  }
}
afterAll(restore);

test("an event has its data, and the navigation works, with no method that is newer than ES2021", async () => {
  hide();
  try {
    const Mothtrap = await import("../src/index");
    const fake = fakeFetch();
    const page = defineComponent({ render: () => h("p", "page") });
    const routes = [
      { path: "/", component: page },
      { path: "/orders/:id", component: page },
    ];
    const router = createRouter({ history: createMemoryHistory(), routes });
    const app = createApp(page);
    const options = { url: "https://errors.example.com", key: `mtp_${"ab".repeat(16)}` };
    app.use(router);
    app.use(Mothtrap.createMothtrap({ ...options, fetch: fake.fetch, router }));
    const later: string[] = [];
    router.afterEach((to) => void later.push(to.path));
    await router.push("/orders/7");
    Mothtrap.addBreadcrumb({ message: "crumb", data: { step: 1 } });
    Mothtrap.captureException(new Error("old browser"), { extra: { order: { id: 7 } } });
    await Mothtrap.close(1000);
    const [event] = fake.sent.flatMap((request) => request.batch.items.map((item) => item.data));
    expect(later).toContain("/orders/7");
    expect(event).toMatchObject({
      transaction: "/orders/:id",
      extra: { order: { id: 7 } },
      breadcrumbs: [{ message: "crumb", data: { step: 1 } }],
    });
  } finally {
    restore();
  }
});
