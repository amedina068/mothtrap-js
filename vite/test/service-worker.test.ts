// A plugin can write its files after the build and outside of the output folder of Vite, for example
// a service worker in `public`.

import { existsSync, utimesSync, writeFileSync } from "node:fs";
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

test("the maps of the service worker stay when the app sets sourcemap", async () => {
  login();
  const own = await buildLaravel(makeApp(APP), { workbox: { sourcemap: true } });
  expect(mapsOf(own.files)).toHaveLength(2);
  expect(own.lines[0]).toMatch(
    /^info: \[mothtrap\] Source maps outside the output \(2\): public.sw\.js\.map, public.workbox-/,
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

describe("a map outside the output folder", () => {
  const MAP = '{"version":3,"sources":["resources/js/app.js"],"mappings":""}';
  const run = (root: string, plugin: Plugin, config = {}) =>
    build(vite, root, {
      plugins: [plugin],
      build: {
        outDir: "public/build/shop",
        rollupOptions: { input: join(root, "resources/js/app.js") },
      },
      publicDir: false,
      ...config,
    });
  const after = (work: () => void): Plugin => ({ name: "after", closeBundle: work });
  const NEW = "If one shows source that must be private, delete it before you deploy.";
  const OLD = "Maps of an earlier build can stay there. Look also for workbox-*.js.map.";

  test("the plugin deletes no map of another build", async () => {
    login();
    const root = makeApp({ ...APP, "resources/widget.js": "window.widget = 1;\n" });
    // The build of another tool, with the source of the app. It ends before the main build.
    const other = async (outDir: string) => {
      await vite.build({
        root,
        configFile: false,
        logLevel: "silent",
        publicDir: false,
        build: {
          outDir,
          emptyOutDir: false,
          sourcemap: true,
          rollupOptions: {
            input: join(root, "resources/widget.js"),
            output: { entryFileNames: "widget.js" },
          },
        },
      });
    };
    const parallel: Plugin = {
      name: "parallel",
      async buildStart() {
        for (const folder of ["public", "public/build", "."]) await other(folder);
      },
    };
    const { lines } = await run(root, parallel);
    expect(mapsOf(filesOf(root)).sort()).toEqual([
      "public/build/widget.js.map",
      "public/widget.js.map",
      "widget.js.map",
    ]);
    expect(lines).toEqual([
      `info: [mothtrap] Source maps outside the output (2): ${shown("public/build/widget.js.map, public/widget.js.map")}. ${NEW}`,
      `info: [mothtrap] The source maps are on ${server.url} (1 new, 0 unchanged).`,
    ]);
  });

  test("the build shows a new map in publicDir", async () => {
    login();
    const root = makeApp({ ...APP, "static/robots.txt": "" });
    const { lines } = await run(
      root,
      after(() => writeFileSync(join(root, "static/sw.js.map"), MAP)),
      {
        publicDir: "static",
        build: { rollupOptions: { input: join(root, "resources/js/app.js") } },
      },
    );
    expect(existsSync(join(root, "static/sw.js.map"))).toBe(true);
    expect(lines[0]).toBe(
      `info: [mothtrap] Source maps outside the output (1): ${shown("static/sw.js.map")}. ${NEW}`,
    );
  });

  test("the build shows an old map only when its script is new", async () => {
    login();
    const names = ["sw", "vendor", "workbox-1a2b3c4d"];
    const old = names.flatMap((name) => [`public/${name}.js`, `public/${name}.js.map`]);
    const root = makeApp({
      ...APP,
      ...Object.fromEntries(old.map((name) => [name, name.endsWith(".map") ? MAP : ""])),
      "public/level.map": "a level of a game",
    });
    const past = new Date(Date.now() - 60_000);
    for (const name of old) utimesSync(join(root, name), past, past);
    const { lines } = await run(
      root,
      after(() => writeFileSync(join(root, "public/sw.js"), "new")),
    );
    expect(mapsOf(filesOf(join(root, "public")))).toHaveLength(4);
    expect(lines[0]).toBe(
      `warn: [mothtrap] Source maps outside the output (1): ${shown("public/sw.js.map")}. ${NEW} ${OLD}`,
    );
  });

  test("the plugin says nothing when the app sets build.sourcemap", async () => {
    login();
    const root = makeApp(APP);
    const { lines } = await run(
      root,
      after(() => writeFileSync(join(root, "public/sw.js.map"), MAP)),
      {
        build: {
          outDir: "public/build",
          sourcemap: true,
          rollupOptions: { input: join(root, "resources/js/app.js") },
        },
      },
    );
    expect(lines).toHaveLength(1);
  });
});
