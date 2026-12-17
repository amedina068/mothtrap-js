// The browser driver of the contract suite. It runs one scenario in Chromium
// with the IIFE build of @rustybar/browser, and prints one JSON line.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./launch.mjs";
import { serve } from "./static.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../..");
const scenario = process.argv[2];
const env = {
  url: process.env.RUSTYBAR_URL,
  downUrl: process.env.RUSTYBAR_DOWN_URL,
  browserKey: process.env.RUSTYBAR_BROWSER_KEY,
  serverKey: process.env.RUSTYBAR_SERVER_KEY,
  disabledKey: process.env.RUSTYBAR_DISABLED_BROWSER_KEY,
  release: process.env.RUSTYBAR_RELEASE,
  environment: process.env.RUSTYBAR_ENVIRONMENT,
};

const bundle = join(here, "static/bundle/app.js");
const site = await serve(join(here, "static"), {
  "/rustybar.iife.js": join(repo, "browser/dist/rustybar.iife.js"),
  "/rustybar.iife.js.map": join(repo, "browser/dist/rustybar.iife.js.map"),
  "/build/assets/app-aaaa1111.js": bundle,
  "/build/assets/app-bbbb2222.js": bundle,
});
const browser = await launch();
const page = await browser.newPage();
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(String(error)));
await page.addInitScript((value) => {
  window.__ENV = value;
  window.__SDK_ERRORS = 0;
  const original = console.error.bind(console);
  console.error = (...args) => {
    if (typeof args[0] === "string" && args[0].startsWith("[rustybar]")) window.__SDK_ERRORS += 1;
    original(...args);
  };
}, env);

let output;
try {
  if (scenario === "browser_bundle_hash") {
    for (const build of ["aaaa1111", "bbbb2222"]) {
      await page.goto(`${site.url}/bundle.html?build=${build}`);
      await page.waitForFunction(() => window.__DONE === true, null, { timeout: 15_000 });
    }
    output = { ok: true };
  } else if (scenario === "browser_pagehide") {
    await page.goto(`${site.url}/page.html`);
    await Promise.all([
      page.waitForURL("**/next.html"),
      page.evaluate(() => window.runScenario("browser_pagehide", window.__ENV)),
    ]);
    await page.waitForTimeout(1000);
    output = { ok: true };
  } else {
    await page.goto(`${site.url}/page.html`);
    output = await page.evaluate(
      ([name, value]) => window.runScenario(name, value),
      [scenario, env],
    );
    output.sdk_errors = await page.evaluate(() => window.__SDK_ERRORS);
  }
} finally {
  await browser.close();
  await site.close();
}

console.log(JSON.stringify({ ok: true, ...output, page_errors: pageErrors.length }));
