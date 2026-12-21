// The React driver of the contract suite. inertia_ssr renders an Inertia page
// in Node. The other scenarios run a React 19 page in Chromium.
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

// Resolve React and Inertia from the react workspace, so that one copy of React runs.
const fromReact = createRequire(join(repo, "react/package.json"));
const load = (specifier) => import(pathToFileURL(fromReact.resolve(specifier)).href);
const { createElement: h } = await load("react");

const Checkout = ({ order }) => h("h1", null, `Checkout ${order}`);

async function inertiaSsr() {
  const { renderToString } = await load("react-dom/server");
  const { createInertiaApp } = await import(
    pathToFileURL(join(repo, "react/node_modules/@inertiajs/react/dist/index.js")).href
  );
  const { ErrorBoundary, init } = await import(
    pathToFileURL(join(repo, "react/dist/index.js")).href
  );
  const { instrumentInertia } = await import(
    pathToFileURL(join(repo, "react/dist/inertia.js")).href
  );
  const { body } = await createInertiaApp({
    page: { component: "Checkout", props: { order: 77 }, url: "/checkout/77", version: "1" },
    render: renderToString,
    resolve: () => Checkout,
    setup({ App, props }) {
      init({ url: env.url, key: env.browserKey });
      instrumentInertia({ on: () => () => {} });
      return h(ErrorBoundary, { fallback: h("p", null, "Fallback") }, h(App, props));
    },
  });
  return { ssr_ok: true, html: body };
}

async function inBrowser() {
  const site = await serve(join(here, "static"), {
    "/app.js": join(here, "dist/app.iife.js"),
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
