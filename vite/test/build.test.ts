import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { build, change, makeApp, placeOf, VERSIONS } from "./app";
import { FakeServer } from "./server";

let server: FakeServer;
beforeEach(async () => {
  server = await new FakeServer().listen();
});
afterEach(() => server.close());

/** The login of a CI, or of a person who sets the env. */
function login() {
  vi.stubEnv("MOTHTRAP_URL", server.url);
  vi.stubEnv("MOTHTRAP_TOKEN", server.token);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe.each(VERSIONS)("Vite %s", (_, vite) => {
  test("uploads the map of each file with its debug id, and writes no map", async () => {
    login();
    const root = makeApp();
    const { files, lines } = await build(vite, root);

    const [upload, ...others] = server.uploads();
    expect(others).toEqual([]);
    expect(upload!.prefix).toBe("~/assets/");
    expect(upload!.release).toBe(false);
    const names = upload!.files.map(({ name }) => name.replace(/-[\w-]{8}\.js\.map$/, "")).sort();
    expect(names).toEqual(["cart", "index", "worker"]);
    expect(new Set(upload!.files.map(({ map }) => map.debugId)).size).toBe(3);
    for (const { name, map } of upload!.files) {
      const code = files[`assets/${name.slice(0, -4)}`]!;
      expect(map.debugId).toMatch(UUID);
      // A tool can add text to the first line after the build. Then the map stays correct.
      expect(code.startsWith("\n")).toBe(true);
      // The statement at the start and the comment at the end.
      expect(code.split(map.debugId)).toHaveLength(3);
      expect(code.trimEnd().split("\n").at(-1)).toBe(`//# debugId=${map.debugId}`);
      expect(map.sourcesContent.length).toBe(map.sources.length);
    }
    const map = (part: string) => upload!.files.find(({ name }) => name.startsWith(part))!;
    const code = (part: string) => files[`assets/${map(part).name.slice(0, -4)}`]!;
    expect(placeOf(code("cart"), "No cart for", map("cart").map)).toBe("src/cart.js:5");
    expect(placeOf(code("worker"), "The worker failed", map("worker").map)).toBe("src/worker.js:2");
    expect(placeOf(code("index"), "startWorker", map("index").map)).toBe("src/main.js:5");

    expect(Object.keys(files).filter((name) => name.endsWith(".map"))).toEqual([]);
    expect(lines).toEqual([
      `info: [mothtrap] The source maps are on ${server.url} (3 new, 0 unchanged).`,
    ]);
  });

  test("the same source gives the same files, with a login and with no login", async () => {
    const root = makeApp();
    const none = await build(vite, root);
    expect(server.requests).toEqual([]);
    expect(none.lines).toEqual([
      "warn: [mothtrap] The source maps are not on Mothtrap. There is no login. Run: npx @mothtrap/cli auth login",
    ]);
    expect(Object.keys(none.files).filter((name) => name.endsWith(".map"))).toEqual([]);

    login();
    const first = await build(vite, root);
    const second = await build(vite, root);
    expect(first.files).toEqual(none.files);
    expect(second.files).toEqual(none.files);
    expect(server.uploads()).toHaveLength(1);
    expect(second.lines).toEqual([
      `info: [mothtrap] The source maps are on ${server.url} (0 new, 3 unchanged).`,
    ]);

    // A comment changes the lines of the source and not the code.
    change(root, "src/cart.js", (code) => `// One more line.\n${code}`);
    const third = await build(vite, root);
    expect(third.files).toEqual(none.files);
    expect(server.uploads()[1]!.files.map(({ name }) => name.slice(0, 5))).toEqual(["cart-"]);
    expect(third.lines).toEqual([
      `info: [mothtrap] The source maps are on ${server.url} (1 new, 2 unchanged).`,
    ]);

    // Other code gives another id.
    change(root, "src/worker.js", (code) => code.replace("failed", "stopped"));
    await build(vite, root);
    const [, , last] = server.uploads();
    // The two other files have the new name of the worker, or of the entry.
    expect(last!.files).toHaveLength(3);
  });

  test.each([{ minify: false }, { minify: undefined }, { minify: undefined, sourcemap: true }])(
    "changes nothing in the code of the app: %o",
    async (config) => {
      // Each text that the plugin looks for is also in the strings of this app.
      const root = makeApp({
        "src/texts.js": `globalThis.texts = [
  "a\\n//# sourceMappingURL=" + globalThis.name,
  "b\\n//# sourceMappingURL=app.js.map",
  "c\\n//# debugId=6d6f7468-7472-4170-8000-000000000001\\n//# sourceMappingURL=app.js.map",
  "6d6f7468-7472-4170-8000-000000000000",
  '__mothtrapDebugIds[t]="6d6f7468-7472-4170-8000-000000000000"',
];
globalThis.last =
  "d\\n//# debugId=6d6f7468-7472-4170-8000-000000000002\\n//# sourceMappingURL=app.js.map";
`,
      });
      const options = {
        build: {
          ...config,
          modulePreload: false,
          rollupOptions: {
            input: `${root}/src/texts.js`,
            output: { entryFileNames: "[name].js" },
          },
        },
      } as const;
      login();
      const plain = (await build(vite, root, { ...options, plugins: false })).files["texts.js"]!;
      const code = (await build(vite, root, options)).files["texts.js"]!;
      const { map } = server.uploads()[0]!.files[0]!;
      expect(code).toMatch(new RegExp(`__mothtrapDebugIds[^;]+["\`]${map.debugId}["\`]`));
      const rest = code
        .replace(/^\n/, "")
        .replace(/try ?\{[\s\S]*?__mothtrapDebugIds[\s\S]*?catch ?(\(\w+\))? ?\{\s*\};?\s*/, "")
        .replace(
          new RegExp(`//# debugId=${map.debugId}\\n(?=(//# sourceMappingURL=texts.js.map\\n?)?$)`),
          "",
        );
      // The comment can add a line break at the end of the file.
      expect(rest.replace(/\n$/, "")).toBe(plain.replace(/\n$/, ""));
    },
  );

  test("keeps the maps of an app that sets build.sourcemap", async () => {
    login();
    const { files } = await build(vite, makeApp(), { build: { sourcemap: true } });
    const maps = Object.keys(files).filter((name) => name.endsWith(".map"));
    expect(maps).toHaveLength(3);
    for (const { name, map } of server.uploads()[0]!.files) {
      expect(JSON.parse(files[`assets/${name}`]!)).toEqual(map);
      const end = files[`assets/${name.slice(0, -4)}`]!.trimEnd().split("\n").slice(-2);
      expect(end).toEqual([`//# debugId=${map.debugId}`, `//# sourceMappingURL=${name}`]);
    }
  });
});
