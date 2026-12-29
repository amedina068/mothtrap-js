import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createContext, runInContext } from "node:vm";
import laravel from "laravel-vite-plugin";
import type { Plugin } from "vite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import mothtrap from "../src/index";
import { PLUGIN_VERSION } from "../src/version";
import { build, hold, makeApp, placeOf, shown, VERSIONS } from "./app";
import { FakeServer } from "./server";

let server: FakeServer;
beforeEach(async () => {
  server = await new FakeServer().listen();
  vi.stubEnv("MOTHTRAP_URL", server.url);
  vi.stubEnv("MOTHTRAP_TOKEN", server.token);
});
afterEach(() => server.close());

const vite = VERSIONS[3]![1];
const mapsOf = (files: Record<string, string>) =>
  Object.keys(files).filter((name) => name.endsWith(".map"));
const sent = () => server.uploads().flatMap(({ files }) => files.map(({ name }) => name));

test("the version of the User-Agent is the version of the package", () => {
  const url = new URL("../package.json", import.meta.url);
  expect(JSON.parse(readFileSync(url, "utf8")).version).toBe(PLUGIN_VERSION);
});

describe.each([VERSIONS[0]!, VERSIONS[3]!])("Vite %s", (_, vite) => {
  test("a build for the server also gets ids and an upload", async () => {
    const root = makeApp({
      "src/server.js":
        'export async function render() {\n  return (await import("./cart.js")).openCart("x");\n}\n',
    });
    const { files } = await build(vite, root, { build: { ssr: "src/server.js" } });
    expect(sent()).toHaveLength(2);
    expect(mapsOf(files)).toEqual([]);
    expect(files["server.js"] ?? files["server.mjs"]).toMatch(/\/\/# debugId=/);
  });

  test("the first line of a program for Node stays the first line", async () => {
    const root = makeApp({
      "src/tool.js":
        '#!/usr/bin/env node\nimport { label } from "./label.js";\nconsole.log(label("server"));\n',
    });
    const { files } = await build(vite, root, { build: { ssr: "src/tool.js" } });
    const [name, code] = Object.entries(files).find(([name]) => name.startsWith("tool."))!;
    expect(code.startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect(code).toMatch(/\/\/# debugId=/);
    expect(execFileSync(process.execPath, [join(root, "dist", name)], { encoding: "utf8" })).toBe(
      "The server page\n",
    );
    const { map } = server.uploads()[0]!.files[0]!;
    expect(placeOf(code, "console.log", map)).toBe("src/tool.js:3");
  });

  test("a file for a script tag runs, and its map is exact", async () => {
    const root = makeApp();
    const { files } = await build(vite, root, {
      build: {
        rollupOptions: {
          input: join(root, "src/cart.js"),
          preserveEntrySignatures: "strict",
          output: { format: "iife", name: "Shop", entryFileNames: "shop.js" },
        },
      },
    });
    const code = files["shop.js"]!;
    const { map } = server.uploads()[0]!.files[0]!;
    const page: any = createContext({ Error });
    runInContext(code, page);
    expect(() => page.Shop.openCart("x")).toThrow("No cart for x, The order page");
    expect(Object.values(page.__mothtrapDebugIds)).toEqual([map.debugId]);
    expect(placeOf(code, "No cart for", map)).toBe("src/cart.js:5");
  });

  test("works with each format, and with the plugins of a worker", async () => {
    const seen: string[] = [];
    const root = makeApp();
    const { files } = await build(vite, root, {
      worker: {
        format: "es",
        plugins: () => [
          {
            name: "own",
            transform(_, id) {
              seen.push(id);
            },
          },
        ],
      },
      build: {
        modulePreload: false,
        rollupOptions: { output: { entryFileNames: "[name].js", chunkFileNames: "[name].js" } },
      },
    });
    expect(seen.join()).toContain("worker.js");
    expect(
      sent()
        .map((name) => name.replace(/-.*/, ""))
        .sort(),
    ).toEqual(["cart.js.map", "index.js.map", "worker"]);
    expect(
      server
        .uploads()
        .map(({ prefix }) => prefix)
        .sort(),
    ).toEqual(["~/", "~/assets/"]);
    for (const [name, code] of Object.entries(files))
      if (name.endsWith(".js")) expect(code).toMatch(/\/\/# debugId=[0-9a-f-]{36}\n$/);
  });

  test("no map of an inline worker or of another plugin goes to the output", async () => {
    const root = makeApp({
      "public/vendor.js.map": '{"version":3,"sources":["../src/main.js"],"mappings":""}',
      "dist/old.js.map": '{"version":3,"sources":["../src/main.js"],"mappings":""}',
      "src/inline.js": 'self.onmessage = () => self.postMessage("done");\n',
      "src/shared.js": 'self.onconnect = () => console.log("done");\n',
      "src/cart.js": `import Worker from "./inline.js?worker&inline";
import Shared from "./shared.js?sharedworker&inline";
export const openCart = () => [new Worker(), new Shared()];
`,
    });
    const past = new Date(Date.now() - 60_000);
    utimesSync(join(root, "dist/old.js.map"), past, past);
    const text = readFileSync(join(root, "src/label.js"), "utf8");
    const map = (source: string, content = text) =>
      JSON.stringify({ version: 3, sources: [source], sourcesContent: [content], mappings: "" });
    const source = join(makeApp(), "src/label.js");
    const late: Record<string, string> = {
      // The path is from the folder of the map, or from the folder of the command.
      "sw.js.map": map("../src/label.js"),
      "runtime.js.map": map("src/label.js"),
      // Workbox keeps its source in the temporary folder.
      "temporary.js.map": map(relative(root, source)),
      // Two maps of a package that the plugin copied.
      "copied.js.map": map("../lib/label.js"),
      "copied-same-path.js.map": map("src/label.js", "export const other = 1;"),
    };
    const other: Plugin = {
      name: "service-worker",
      enforce: "post",
      generateBundle: {
        order: "post",
        handler() {
          for (const fileName of ["late.js.map", "assets/late.css.map"])
            this.emitFile({ type: "asset", fileName, source: map("src/label.js") });
          this.emitFile({ type: "asset", fileName: "level.map", source: '{"walls":[]}' });
        },
      },
      async closeBundle() {
        await new Promise((done) => setTimeout(done, 50));
        for (const [name, content] of Object.entries(late))
          writeFileSync(join(root, "dist", name), content);
      },
    };
    // The helper `build` looks for a map in the output.
    const { files, lines } = await build(vite, root, {
      plugins: [other],
      build: { emptyOutDir: false },
    });
    expect(mapsOf(files).sort()).toEqual([
      "copied-same-path.js.map",
      "copied.js.map",
      "level.map",
      "old.js.map",
      "vendor.js.map",
    ]);
    expect(lines.slice(0, 2)).toEqual([
      "info: [mothtrap] Removed 5 source maps that another plugin put in the output.",
      `info: [mothtrap] 2 source maps of other tools are still in the output, for example ${shown("dist/copied-same-path.js.map, dist/copied.js.map")}. If they show your source, delete them before you deploy.`,
    ]);
    const names = server.uploads().flatMap(({ files }) => files.map(({ name }) => name));
    for (const name of names) expect(files).toHaveProperty([`assets/${name.slice(0, -4)}`]);
  });

  test("no map stays in silence when a tool changes a file after the build", async () => {
    const root = makeApp();
    const map = (source: string) =>
      JSON.stringify({ version: 3, sources: [source], sourcesContent: ["old"], mappings: "" });
    const other: Plugin = {
      name: "minifier",
      closeBundle() {
        writeFileSync(join(root, "dist/shop.js"), "new");
        writeFileSync(join(root, "dist/shop.js.map"), map("shop.js"));
        for (const name of ["a", "b", "c", "d"])
          writeFileSync(join(root, `dist/copied-${name}.js.map`), map(`${name}.ts`));
      },
    };
    const { files, lines } = await build(vite, root, {
      plugins: [other],
      build: { rollupOptions: { output: { entryFileNames: "shop.js" } } },
    });
    expect(files).not.toHaveProperty(["shop.js.map"]);
    expect(lines.slice(0, 2)).toEqual([
      "info: [mothtrap] Removed 1 source map that another plugin put in the output.",
      `info: [mothtrap] 4 source maps of other tools are still in the output, for example ${shown("dist/copied-a.js.map, dist/copied-b.js.map, dist/copied-c.js.map")}. If they show your source, delete them before you deploy.`,
    ]);
  });

  // An administrator of Linux or macOS can delete all the files.
  test.skipIf(process.getuid?.() === 0)("tries again to delete a map that is in use", async () => {
    const root = makeApp({ "dist/locked/a.js": "", "dist/busy/a.js": "" });
    const free: (() => Promise<void>)[] = [];
    const other: Plugin = {
      name: "service-worker",
      async closeBundle() {
        for (const name of ["locked/open.js.map", "busy/late.js.map"]) {
          const file = join(root, "dist", name);
          writeFileSync(file, '{"version":3,"sources":["src/label.js"],"mappings":""}');
          free.push(await hold(file));
        }
        setTimeout(() => free.pop()!(), 100);
      },
    };
    const { lines } = await build(vite, root, {
      plugins: [other],
      build: { emptyOutDir: false },
    }).finally(() => Promise.all(free.map((run) => run())));
    expect(lines).toEqual([
      "info: [mothtrap] Removed 1 source map that another plugin put in the output.",
      `warn: [mothtrap] These source maps are still in the output (1): ${shown("dist/locked/open.js.map")}. Delete them before you deploy, because they show your source.`,
      `info: [mothtrap] The source maps are on ${server.url} (3 new, 0 unchanged).`,
    ]);
  });

  test.skipIf(process.getuid?.() === 0)("tells about a map that it cannot read", async () => {
    const root = makeApp({ "dist/locked/a.js": "" });
    const free: (() => Promise<void>)[] = [];
    const other: Plugin = {
      name: "service-worker",
      async closeBundle() {
        for (const name of ["locked/open.js.map", "late.js.map"]) {
          const file = join(root, "dist", name);
          writeFileSync(file, '{"version":3,"sources":["src/label.js"],"mappings":""}');
          free.push(await hold(file, "read"));
        }
        setTimeout(() => free.pop()!(), 100);
      },
    };
    const { lines } = await build(vite, root, {
      plugins: [other],
      build: { emptyOutDir: false },
      after: () => Promise.all(free.map((run) => run())),
    }).finally(() => Promise.all(free.map((run) => run())));
    expect(lines).toEqual([
      "info: [mothtrap] Removed 1 source map that another plugin put in the output.",
      `warn: [mothtrap] These source maps are still in the output (1): ${shown("dist/locked/open.js.map")}. Delete them before you deploy, because they show your source.`,
      `info: [mothtrap] The source maps are on ${server.url} (3 new, 0 unchanged).`,
    ]);
  });

  // Windows has no such permissions, and an administrator can read and delete all the files.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a folder that the build cannot read or change does not stop the build",
    async () => {
      const root = makeApp({ "dist/closed/a.js": "", "dist/locked/a.js": "" });
      const open = () => {
        for (const name of ["closed", "locked"]) chmodSync(join(root, "dist", name), 0o700);
      };
      const other: Plugin = {
        name: "service-worker",
        closeBundle() {
          const map = '{"version":3,"sources":["src/label.js"],"mappings":""}';
          writeFileSync(join(root, "dist/locked/open.js.map"), map);
          writeFileSync(join(root, "dist/sw.js.map"), map);
          chmodSync(join(root, "dist/locked"), 0o500);
          chmodSync(join(root, "dist/closed"), 0);
        },
      };
      const { lines } = await build(vite, root, {
        plugins: [other],
        build: { emptyOutDir: false },
        after: open,
      }).finally(open);
      expect(lines).toEqual([
        "info: [mothtrap] Removed 1 source map that another plugin put in the output.",
        "warn: [mothtrap] These source maps are still in the output (1): dist/locked/open.js.map. Delete them before you deploy, because they show your source.",
        `info: [mothtrap] The source maps are on ${server.url} (3 new, 0 unchanged).`,
      ]);
    },
  );

  test("the token never goes into a file, also when the app shows its env", async () => {
    vi.stubEnv("MOTHTRAP_URL", undefined);
    vi.stubEnv("MOTHTRAP_TOKEN", undefined);
    const root = makeApp({
      ".env": `MOTHTRAP_URL=${server.url}\nMOTHTRAP_TOKEN="${server.token}"\nMOTHTRAP_KEY=key-of-the-app\n`,
      "src/cart.js": "export const openCart = () => alert(JSON.stringify(import.meta.env));\n",
    });
    const plain = await build(vite, root, { build: { sourcemap: true } });
    expect(sent()).toHaveLength(3);
    expect(JSON.stringify(plain.files)).not.toContain("MOTHTRAP");
    expect(plain.lines).toHaveLength(1);

    const open = await build(vite, root, {
      envPrefix: ["VITE_", "MOTHTRAP_"],
      build: { sourcemap: true },
    });
    const all = JSON.stringify(open.files) + open.output + JSON.stringify(server.uploads());
    expect(all).toContain("MOTHTRAP_TOKEN");
    expect(all).not.toContain(server.token);
    expect(all).not.toContain(server.token.slice(2));
    expect(open.lines.filter((line) => line.startsWith("warn"))).toEqual([
      "warn: [mothtrap] Your API token was in a file of the build. The plugin removed it. Remove MOTHTRAP_ from envPrefix.",
    ]);
  });
});

test("with the Laravel plugin, the maps have the URL path of public/build", async () => {
  const root = makeApp({
    "resources/js/app.js": "window.pay = () => {\n  throw new Error('No card');\n};\n",
    artisan: "",
  });
  const options = {
    plugins: [laravel({ input: ["resources/js/app.js"], refresh: true })],
    build: { outDir: "public/build" },
  };
  const first = await build(vite, root, options);
  expect(server.uploads()[0]!.prefix).toBe("~/build/assets/");
  expect(Object.keys(JSON.parse(first.files["manifest.json"]!))).toEqual(["resources/js/app.js"]);
  expect(mapsOf(first.files)).toEqual([]);

  // The build empties public/build, and the files are the same.
  const second = await build(vite, root, options);
  expect(second.files).toEqual(first.files);

  vi.stubEnv("ASSET_URL", "https://cdn.example.com");
  server.stored.clear();
  await build(vite, root, options);
  expect(server.uploads()[1]!.prefix).toBe("https://cdn.example.com/build/assets/");
});

test.each([
  ["/shop/", "~/shop/assets/"],
  ["./", "~/assets/"],
  ["https://cdn.example.com/a/", "https://cdn.example.com/a/assets/"],
  ["//cdn.example.com/", "https://cdn.example.com/assets/"],
])("the base %s gives the prefix %s", async (base, prefix) => {
  await build(vite, makeApp(), { base });
  expect(server.uploads()[0]!.prefix).toBe(prefix);
});

test("the options are the server, the token and the project", async () => {
  vi.stubEnv("MOTHTRAP_URL", "https://other.example.com");
  vi.stubEnv("MOTHTRAP_TOKEN", "7|another-token");
  server.projects.push({ id: 8, slug: "blog" });
  await build(vite, makeApp(), {
    options: { url: server.url, token: server.token, project: "blog" },
  });
  expect(server.requests.at(-1)!.path).toBe("/projects/blog/source-maps");
});

test("the build succeeds with one line when the upload fails", async () => {
  const root = makeApp();
  server.reply = () => ({ status: 500 });
  const failed = await build(vite, root);
  expect(failed.lines).toEqual([
    `warn: [mothtrap] The source maps are not on Mothtrap. ${server.url} answered HTTP 500. To upload the maps, run the build again.`,
  ]);
  // A map never goes to the public folder.
  expect(mapsOf(failed.files)).toEqual([]);

  // The next build sends the maps.
  server.reply = () => undefined;
  const next = await build(vite, root);
  expect(next.files).toEqual(failed.files);
  expect(sent()).toHaveLength(3);
});

test("a map that the server refuses gets one line", async () => {
  server.reply = (_, path, body) =>
    path.endsWith("/source-maps") && body.includes("cart-")
      ? { status: 422, body: { message: "The map is not valid." } }
      : undefined;
  const { lines } = await build(vite, makeApp());
  expect(lines).toEqual([
    expect.stringMatching(
      /^warn: \[mothtrap\] 1 of 3 source maps are not on Mothtrap\. The first one is assets\/cart-.{8}\.js\.map\. The answer of the Mothtrap server: The map is not valid\.$/,
    ),
  ]);
});

test("an app that turns off the maps gets one line", async () => {
  const { lines, files } = await build(vite, makeApp(), { build: { sourcemap: false } });
  expect(lines).toEqual([
    "warn: [mothtrap] The source maps are not on Mothtrap. build.sourcemap is false. Remove it from the config of Vite.",
  ]);
  expect(mapsOf(files)).toEqual([]);
  expect(server.requests).toEqual([]);
});

test("a build that fails uploads nothing", async () => {
  const root = makeApp({ "src/cart.js": "export function (" });
  await expect(build(vite, root)).rejects.toThrow();
  expect(server.requests).toEqual([]);
  expect(existsSync(join(root, "dist"))).toBe(false);
});

test("does nothing in a library, in the watch mode and in the dev server", async () => {
  const root = makeApp();
  const { files, lines } = await build(vite, root, {
    build: { lib: { entry: "src/cart.js", formats: ["es"], fileName: "cart" } },
  });
  expect(JSON.stringify(files)).not.toMatch(/debugId|mothtrap/i);
  expect(lines).toEqual([]);

  const dev = await vite.createServer({
    root,
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, ws: false },
    plugins: [mothtrap()],
  });
  expect((await dev.transformRequest("/src/label.js"))!.code).not.toContain("mothtrap");
  await dev.close();

  const watcher = (await vite.build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [mothtrap()],
    build: { watch: {} },
  })) as any;
  await new Promise<void>((resolve) => {
    watcher.on("event", ({ code }: { code: string }) => code === "END" && resolve());
  });
  await watcher.close();
  const html = readFileSync(join(root, "dist/index.html"), "utf8");
  const entry = readFileSync(join(root, "dist", /assets\/index-[^"]+\.js/.exec(html)![0]), "utf8");
  expect(entry).not.toContain("mothtrap");
  expect(server.requests).toEqual([]);
});
