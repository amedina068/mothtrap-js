// A plugin can write its files after the build and outside of the output folder of Vite, for example
// a service worker in `public`.

import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import laravel from "laravel-vite-plugin";
import type { Plugin } from "vite";
import { VitePWA, type VitePWAOptions } from "vite-plugin-pwa";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { build, filesOf, makeApp, shown, VERSIONS } from "./app";
import { FakeServer } from "./server";

let server: FakeServer;
beforeEach(async () => {
  server = await new FakeServer().listen();
});
afterEach(() => server.close());

const login = () => {
  vi.stubEnv("MOTHTRAP_URL", server.url);
  vi.stubEnv("MOTHTRAP_TOKEN", server.token);
};
const vite = VERSIONS[3]![1];
const mapsOf = (files: Record<string, string>) =>
  Object.keys(files).filter((name) => name.endsWith(".map"));

const APP = {
  artisan: "",
  "package.json": '{ "name": "shop" }',
  "public/index.php": "<?php\n",
  "resources/js/app.js": "window.pay = () => {\n  throw new Error('No card');\n};\n",
  "resources/js/sw.js":
    'const files = self.__WB_MANIFEST;\nself.addEventListener("install", () => console.log(files));\n',
};
const inject = { strategies: "injectManifest", srcDir: "resources/js" } as const;

/** Builds a Laravel app with the service worker in `public`. The result has all of `public`. */
async function buildLaravel(root: string, pwa: Partial<VitePWAOptions>, plugins: unknown = []) {
  const { lines } = await build(vite, root, {
    build: { outDir: "public/build" },
    plugins: [
      laravel({ input: ["resources/js/app.js"], refresh: true }),
      // Vite also accepts a promise.
      Promise.resolve(
        VitePWA({ outDir: "public", buildBase: "/build/", injectRegister: null, ...pwa }),
      ),
      plugins as Plugin[],
    ],
  });
  return { files: filesOf(join(root, "public")), lines };
}

describe.each<[name: string, pwa: Partial<VitePWAOptions>]>([
  ["generateSW", { workbox: { navigateFallback: null } }],
  ["injectManifest", inject],
  ["injectManifest, iife", { ...inject, injectManifest: { rollupFormat: "iife" } }],
  ["closeBundleOrder: post", { integration: { closeBundleOrder: "post" } }],
])("vite-plugin-pwa in public of a Laravel app: %s", (_, pwa) => {
  test("no map is public, and a login does not change the files", async () => {
    const none = await buildLaravel(makeApp(APP), pwa);
    expect(none.lines).toHaveLength(1);
    expect(server.requests).toEqual([]);

    login();
    const { files, lines } = await buildLaravel(makeApp(APP), pwa);
    expect(lines).toEqual([
      `info: [mothtrap] The source maps are on ${server.url} (1 new, 0 unchanged).`,
    ]);
    expect(Object.keys(files)).toContain("sw.js");
    expect(mapsOf(files)).toEqual([]);
    expect(files["sw.js"]).not.toContain("sourceMappingURL");
    expect(files).toEqual(none.files);
  });
});

test.each(VERSIONS)("vite-plugin-pwa in the output folder, with Vite %s", async (_, vite) => {
  const run = () => build(vite, makeApp(), { plugins: [VitePWA() as Plugin[]] });
  const none = await run();
  login();
  const { files, lines } = await run();
  expect(lines).toHaveLength(1);
  expect(files).toHaveProperty(["sw.js"]);
  expect(files).toEqual(none.files);
});

test("the maps of the service worker stay only when the app sets build.sourcemap", async () => {
  login();
  const own = await buildLaravel(makeApp(APP), { workbox: { sourcemap: true } });
  expect(mapsOf(own.files)).toEqual([]);
  expect(own.lines[0]).toBe(
    "info: [mothtrap] Removed 2 source maps that another plugin put in the output.",
  );

  const { files } = await build(vite, makeApp(), {
    build: { sourcemap: true },
    plugins: [VitePWA() as Plugin[]],
  });
  expect(files).toHaveProperty(["sw.js.map"]);
});

test("two builds with the same plugin object", async () => {
  login();
  const plugins = [VitePWA() as Plugin[]];
  const [main] = plugins[0]!.filter(({ name }) => name === "vite-plugin-pwa");
  const hook = main!.configResolved;
  const first = await build(vite, makeApp(), { plugins });
  expect(main!.configResolved).toBe(hook);
  expect(mapsOf(first.files)).toEqual([]);
  const second = await build(vite, makeApp(), { plugins, build: { sourcemap: true } });
  expect(second.files).toHaveProperty(["sw.js.map"]);
});

describe("another plugin that writes a map near the output folder", () => {
  const MAP = '{"version":3,"sources":["resources/js/app.js"],"mappings":""}';
  const worker = (root: string, names: string[]): Plugin => {
    let sourcemap: unknown;
    return {
      name: "service-worker",
      configResolved(config) {
        sourcemap = config.build.sourcemap;
      },
      closeBundle() {
        for (const name of names) {
          mkdirSync(join(root, name, ".."), { recursive: true });
          writeFileSync(join(root, name), "new");
          if (sourcemap) writeFileSync(join(root, `${name}.map`), MAP);
        }
      },
    };
  };
  const run = (root: string, names: string[], config = {}) =>
    build(vite, root, {
      plugins: [worker(root, names)],
      build: {
        outDir: "public/build",
        rollupOptions: { input: join(root, "resources/js/app.js") },
      },
      publicDir: false,
      ...config,
    });

  test("the plugin removes the map of this build", async () => {
    login();
    const root = makeApp(APP);
    const { lines } = await run(root, ["public/sw.js"]);
    expect(mapsOf(filesOf(join(root, "public")))).toEqual([]);
    expect(lines[0]).toBe(
      "info: [mothtrap] Removed 1 source map that another plugin put in the output.",
    );
  });

  test("also in publicDir, when it has no output folder", async () => {
    login();
    const root = makeApp(APP);
    await run(root, ["static/sw.js"], {
      publicDir: "static",
      build: { rollupOptions: { input: join(root, "resources/js/app.js") } },
    });
    expect(existsSync(join(root, "static/sw.js"))).toBe(true);
    expect(existsSync(join(root, "static/sw.js.map"))).toBe(false);
  });

  test("a map from before the build stays, and the build shows it", async () => {
    login();
    const old = { "public/vendor.js": "", "public/vendor.js.map": MAP };
    const root = makeApp({
      ...APP,
      ...old,
      "public/sw.js": "",
      "public/sw.js.map": MAP,
      "public/other.js": "",
      "public/other.js.map": MAP,
      // Not in a folder of the build.
      "app.js.map": MAP,
      "resources/js/app.js.map": MAP,
    });
    const past = new Date(Date.now() - 60_000);
    for (const name of Object.keys(filesOf(join(root, "public"))))
      utimesSync(join(root, "public", name), past, past);
    const other: Plugin = {
      name: "no-map",
      closeBundle: () => writeFileSync(join(root, "public/other.js"), "new"),
    };
    const { lines } = await run(root, ["public/sw.js"], {
      plugins: [worker(root, ["public/sw.js"]), other],
    });
    expect(mapsOf(filesOf(root)).sort()).toEqual([
      "app.js.map",
      "public/other.js.map",
      "public/sw.js.map",
      "public/vendor.js.map",
      "resources/js/app.js.map",
    ]);
    expect(lines).toEqual([
      `warn: [mothtrap] These source maps were there before the build (2): ${shown("public/other.js.map, public/sw.js.map")}. If they show your source, delete them before you deploy.`,
      `info: [mothtrap] The source maps are on ${server.url} (1 new, 0 unchanged).`,
    ]);

    // The next build has the same line until the person deletes the maps.
    for (const name of ["other", "sw"]) rmSync(join(root, `public/${name}.js.map`));
    const next = await run(root, ["public/sw.js"]);
    expect(next.lines).toEqual([
      "info: [mothtrap] Removed 1 source map that another plugin put in the output.",
      `info: [mothtrap] The source maps are on ${server.url} (0 new, 1 unchanged).`,
    ]);
  });
});
