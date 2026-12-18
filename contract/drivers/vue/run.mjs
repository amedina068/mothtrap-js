// The Vue driver of the contract suite. inertia_ssr renders an Inertia page in
// Node. The other scenarios run a Vue 3 page in Chromium.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch } from "../browser/launch.mjs";
import { serve } from "../browser/static.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../..");
const scenario = process.argv[2];
const env = {
  url: process.env.MOTHTRAP_URL,
  browserKey: process.env.MOTHTRAP_BROWSER_KEY,
  release: process.env.MOTHTRAP_RELEASE,
  environment: process.env.MOTHTRAP_ENVIRONMENT,
};

// Resolve Vue and Inertia from the JS workspace, so that one copy of Vue runs.
const fromJs = createRequire(join(repo, "vue/package.json"));
const load = (specifier) => import(pathToFileURL(fromJs.resolve(specifier)).href);

async function inertiaSsr() {
  const { createSSRApp, defineComponent, h } = await load("vue");
  const { renderToString } = await load("vue/server-renderer");
  const { createInertiaApp } = await import(
    pathToFileURL(join(repo, "node_modules/@inertiajs/vue3/dist/index.js")).href
  );
  const { createMothtrap } = await import(pathToFileURL(join(repo, "vue/dist/index.js")).href);
  const { instrumentInertia } = await import(pathToFileURL(join(repo, "vue/dist/inertia.js")).href);
  const Checkout = defineComponent({
    name: "Checkout",
    props: { order: Number },
    setup: (props) => () => h("h1", `Checkout ${props.order}`),
  });
  const { body } = await createInertiaApp({
    page: { component: "Checkout", props: { order: 77 }, url: "/checkout/77", version: "1" },
    render: renderToString,
    resolve: () => Checkout,
    setup({ App, props, plugin }) {
      const app = createSSRApp({ render: () => h(App, props) }).use(plugin);
      app.use(createMothtrap({ url: env.url, key: env.browserKey }));
      instrumentInertia({ on: () => () => {} });
      return app;
    },
  });
  return { ssr_ok: true, html: body };
}

async function inBrowser() {
  const site = await serve(join(here, "static"), {
    "/vendor/vue.js": fromJs.resolve("vue/dist/vue.esm-browser.prod.js"),
    "/mothtrap/browser.js": join(repo, "browser/dist/index.js"),
    "/mothtrap/vue.js": join(repo, "vue/dist/index.js"),
  });
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${site.url}/page.html`);
    await page.waitForFunction(() => typeof window.runScenario === "function");
    return await page.evaluate(([name, value]) => window.runScenario(name, value), [scenario, env]);
  } finally {
    await browser.close();
    await site.close();
  }
}

const output = scenario === "inertia_ssr" ? await inertiaSsr() : await inBrowser();
console.log(JSON.stringify({ ok: true, ...output }));
