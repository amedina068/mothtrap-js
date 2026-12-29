// The Mothtrap plugin for Vite. It puts a debug id into each JavaScript file and into its source
// map, and uploads the maps. The SDK sends the ids of the files in a stack, so the server finds
// the maps with no release.
import { dirname, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Plugin, ResolvedConfig, Rollup, UserConfig } from "vite";
import { foldersNear, isSourceMap, mapsIn, removeMaps } from "./clean";
import { readDebugId, STATEMENT, withDebugId } from "./debug-id";
import { hideFromServiceWorker } from "./service-worker";
import { findSettings, type MothtrapOptions, Problem, type Settings } from "./settings";
import { type MapFile, upload } from "./upload";

export type { MothtrapOptions } from "./settings";

const SCRIPT = /\.[cm]?js$/;

/**
 * Uploads the source maps of `vite build`. It needs no options: it uses the login of the Mothtrap
 * CLI, or `MOTHTRAP_URL` and `MOTHTRAP_TOKEN`, and the project of `.mothtrap.json`.
 */
export default function mothtrap(options: MothtrapOptions = {}): Plugin[] {
  let config: ResolvedConfig | undefined;
  let settings: Settings | undefined;
  /** Why there is no upload. */
  let problem: unknown;
  /** True when the app does not set build.sourcemap. Then no map goes to the output folder. */
  let ours = false;
  /** The maps of the output that Vite writes now, and the maps on the disk. */
  let maps: MapFile[] = [];
  let written: Map<string, MapFile> | undefined;
  /** The output folders, and if the maps in them are ours. */
  const folders = new Map<string, boolean>();
  /** The folders near them, with the maps from before the build. */
  const near = new Map<string, Map<string, number>>();
  let showAgain = () => {};
  /** The paths of the files that Vite wrote. */
  const built = new Set<string>();
  let start = 0;
  /** The tokens that the app can put into its files by mistake. */
  const secrets = new Set<string>();
  let leaked = false;

  const apply: Plugin["apply"] = ({ build }, { command }) =>
    command === "build" && !build?.watch && !build?.lib;

  const warn = (text: string) => {
    let line = `[mothtrap] ${text}`;
    for (const secret of secrets) line = line.replaceAll(secret, "[token]");
    config?.logger.warn(line);
  };

  const hide = (code: string): string => {
    let clean = code;
    for (const secret of secrets) clean = clean.replaceAll(secret, "*".repeat(secret.length));
    if (clean !== code && !leaked) {
      leaked = true;
      warn(
        "Your API token was in a file of the build. The plugin removed it. Remove MOTHTRAP_ from envPrefix.",
      );
    }
    return clean;
  };

  const ids = (): Plugin => ({
    name: "mothtrap:debug-id",
    apply,
    intro: () => STATEMENT,
    // After the minifier, and before a plugin that makes a hash of the files.
    generateBundle: {
      order: "pre",
      handler(output, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== "chunk") continue;
          const code = withDebugId(chunk.fileName, hide(chunk.code));
          if (code === chunk.code) continue;
          chunk.code = code;
          if (output.sourcemap !== "inline" && !code.startsWith("#!")) moveDown(chunk, bundle);
        }
      },
    },
  });

  return [
    ids(),
    {
      name: "mothtrap:source-maps",
      apply,
      config: {
        // Another plugin can set build.sourcemap first.
        order: "post",
        async handler(user, { mode }) {
          settings = problem = undefined;
          showAgain();
          folders.clear();
          near.clear();
          built.clear();
          start = Date.now();
          try {
            settings = await readSettings(user, mode);
          } catch (error) {
            problem = error;
          }
          const add: UserConfig = { worker: { plugins: () => [ids()] } };
          ours = user.build?.sourcemap === undefined;
          // With no login, the maps have no use, and they make the build slow.
          if (ours && settings) {
            add.build = { sourcemap: "hidden" };
            showAgain = await hideFromServiceWorker(
              user.plugins,
              ({ build }) => build.sourcemap === "hidden",
            );
          }
          return add;
        },
      },
      configResolved(resolved) {
        config = resolved;
        showAgain();
        look(resolved.build.outDir);
        for (const { build } of Object.values(resolved.environments ?? {})) look(build.outDir);
        if (resolved.build.sourcemap !== (settings ? "hidden" : false)) ours = false;
      },
      renderStart: (output) => look(output.dir),
      // After Vite wrote the final map of each file and the files of the workers.
      generateBundle: {
        order: "post",
        handler(output, bundle) {
          // An environment of the app can set its own build.sourcemap.
          const remove = ours && output.sourcemap === "hidden";
          const found = takeMaps(bundle, remove);
          maps = settings ? found : [];
          const folder = output.dir ?? (output.file && dirname(output.file));
          if (folder) {
            folders.set(resolve(folder), remove);
            for (const name of Object.keys(bundle)) built.add(resolve(folder, name));
          }
          for (const file of Object.values(bundle))
            if (file.type === "asset" && typeof file.source === "string") {
              const source = hide(file.source);
              if (source !== file.source) file.source = source;
            }
        },
      },
      // A build can have more than one output. The server has one map for each id.
      writeBundle() {
        written ??= new Map();
        for (const map of maps) written.set(map.debugId, map);
        maps = [];
      },
      // After the other plugins. Vite also calls it after an error. Then there is no output.
      closeBundle: {
        order: "post",
        sequential: true,
        async handler() {
          const files = written?.values();
          written = undefined;
          if (!files) return;
          const skip = new Set([...folders].filter(([, remove]) => !remove).map(([path]) => path));
          const { root = "", publicDir = "" } = config ?? {};
          let removed = 0;
          // One output folder can be in another one.
          const left = new Set<string>();
          const others = new Set<string>();
          const old = new Set<string>();
          const places = [...folders].filter(([, remove]) => remove).map(([path]) => path);
          const outside = places.length
            ? [...near.keys()].filter((path) => !folders.has(path))
            : [];
          for (const folder of [...places, ...outside]) {
            const before = folders.has(folder) ? undefined : near.get(folder);
            const remaining = () => {
              const result = removeMaps(folder, {
                since: start,
                publicDir: before ? "" : publicDir,
                skip,
                built,
                before,
              });
              removed += result.removed;
              return result;
            };
            let result = remaining();
            // On Windows, a virus scanner or an editor can use a new file for a short time.
            if (result.left.length) {
              await sleep(500);
              result = remaining();
            }
            for (const file of result.left) left.add(relative(root, file));
            for (const file of result.others) others.add(relative(root, file));
            for (const file of result.old) old.add(relative(root, file));
          }
          if (removed)
            config?.logger.info(
              `[mothtrap] Removed ${removed} source ${removed === 1 ? "map" : "maps"} that another plugin put in the output.`,
            );
          if (others.size)
            config?.logger.info(
              others.size === 1
                ? `[mothtrap] 1 source map of another tool is still in the output: ${firstOf(others)}. If it shows your source, delete it before you deploy.`
                : `[mothtrap] ${others.size} source maps of other tools are still in the output, for example ${firstOf(others)}. If they show your source, delete them before you deploy.`,
            );
          if (left.size)
            warn(
              `These source maps are still in the output (${left.size}): ${firstOf(left)}. Delete them before you deploy, because they show your source.`,
            );
          if (old.size)
            warn(
              `These source maps were there before the build (${old.size}): ${firstOf(old)}. If they show your source, delete them before you deploy.`,
            );
          await send([...files]);
        },
      },
    },
  ];

  /** Remembers the maps near an output folder, so the plugin never deletes one of them. */
  function look(output: string | undefined): void {
    if (!output || !config) return;
    const { root, publicDir } = config;
    for (const folder of foldersNear(resolve(root, output), root, publicDir))
      if (!near.has(folder)) near.set(folder, mapsIn(folder));
  }

  async function readSettings(user: UserConfig, mode: string): Promise<Settings> {
    const root = resolve(user.root ?? ".");
    const names = ["MOTHTRAP_URL", "MOTHTRAP_TOKEN", "MOTHTRAP_PROJECT"];
    let env: Record<string, string | undefined> = process.env;
    if (user.envDir !== false) {
      const { loadEnv } = await import("vite");
      env = loadEnv(mode, resolve(root, user.envDir ?? "."), names);
    }
    for (const secret of [options.token, env.MOTHTRAP_TOKEN])
      if (secret && secret.length > 8) secrets.add(secret);
    const found = findSettings(options, root, env);
    secrets.add(found.token);
    return found;
  }

  async function send(files: MapFile[]): Promise<void> {
    try {
      if (problem) throw problem;
      if (!settings) return;
      if (!files.length) {
        const value = config?.build.sourcemap;
        if (value === false || value === "inline")
          throw new Problem(`build.sourcemap is ${value}. Remove it from the config of Vite.`);
        return;
      }
      const { sent, known, refused, reason } = await upload(files, prefix, settings);
      if (refused)
        return warn(`${refused} of ${files.length} source maps are not on Mothtrap. ${reason}`);
      config?.logger.info(
        `[mothtrap] The source maps are on ${settings.url} (${sent} new, ${known} unchanged).`,
      );
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      warn(`The source maps are not on Mothtrap. ${text}`);
    }
  }

  /** The start of the name of each map: the URL path of the folder, or the URL of the CDN. */
  function prefix(folder: string): string {
    const base = config?.base ?? "/";
    if (/^https?:\/\//.test(base)) return base + folder;
    if (base.startsWith("//")) return `https:${base}${folder}`;
    return `~/${base.replace(/^\.?\/*/, "")}${folder}`;
  }
}

/**
 * Puts an empty line before the code. Do not remove it: some tools add text to the first line of a
 * file after the build, and without this line they move the code away from the map on the server.
 */
function moveDown(chunk: Rollup.OutputChunk, bundle: Rollup.OutputBundle): void {
  chunk.code = `\n${chunk.code}`;
  if (chunk.map) chunk.map.mappings = `;${chunk.map.mappings}`;
  const asset = bundle[chunk.sourcemapFileName ?? `${chunk.fileName}.map`];
  if (asset?.type === "asset")
    asset.source = textOf(asset.source).replace('"mappings":"', '"mappings":";');
}

/** The maps of the bundle with their debug ids. With `remove`, they do not go to the disk. */
function takeMaps(bundle: Rollup.OutputBundle, remove: boolean): MapFile[] {
  const scripts = new Map<string, string>();
  for (const [name, file] of Object.entries(bundle)) {
    if (file.type === "chunk") scripts.set(file.sourcemapFileName ?? `${name}.map`, name);
    // The file of a worker is an asset of the app.
    else if (SCRIPT.test(name)) scripts.set(`${name}.map`, name);
  }
  const maps: MapFile[] = [];
  for (const [name, script] of scripts) {
    const asset = bundle[name];
    if (asset?.type !== "asset") continue;
    const file = bundle[script]!;
    const code = file.type === "chunk" ? file.code : textOf(file.source);
    const debugId = readDebugId(code);
    if (debugId) {
      const map = JSON.parse(textOf(asset.source));
      const content = JSON.stringify({ ...map, debugId });
      if (map.sources?.length) maps.push({ file: script, debugId, content: Buffer.from(content) });
      if (!remove) asset.source = content;
    }
    if (remove) delete bundle[name];
  }
  // For example the map of an inline worker, which has no file.
  if (remove)
    for (const [name, file] of Object.entries(bundle))
      if (file.type === "asset" && isSourceMap(name, () => textOf(file.source)))
        delete bundle[name];
  return maps;
}

const firstOf = (names: Set<string>): string => [...names].slice(0, 3).join(", ");

const textOf = (source: string | Uint8Array): string =>
  typeof source === "string" ? source : Buffer.from(source).toString("utf8");
