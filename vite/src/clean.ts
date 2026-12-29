import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** True for a source map. A file such as `level.map` of a game is not a source map. */
export function isSourceMap(name: string, content: () => string): boolean {
  if (!name.endsWith(".map")) return false;
  try {
    const map = JSON.parse(content());
    return map?.version === 3 && Array.isArray(map.sources ?? map.sections);
  } catch {
    return false;
  }
}

/** The maps in a folder, but not in the folders in it, with the time of the last change. */
export function mapsIn(folder: string): Map<string, number> {
  const maps = new Map<string, number>();
  for (const name of attempt(() => readdirSync(folder)) ?? []) {
    const file = join(folder, name);
    const time = name.endsWith(".map") && attempt(() => statSync(file).mtimeMs);
    if (time) maps.set(file, time);
  }
  return maps;
}

/**
 * The folders near an output folder where a plugin can write, for example `public` for `public/build`.
 * The folder of the app is not one of them.
 */
export function foldersNear(output: string, root: string, publicDir: string): string[] {
  const near = publicDir ? [resolve(publicDir)] : [];
  for (let folder = dirname(output); folder !== dirname(folder); folder = dirname(folder)) {
    if (folder === resolve(root) || existsSync(join(folder, "package.json"))) return near;
    near.push(folder);
  }
  // The output is not in a folder with an app.
  return near.slice(0, publicDir ? 2 : 1);
}

interface Late {
  since: number;
  publicDir: string;
  skip: Set<string>;
  /** The maps from before the build. With it, the search does not go into the folders in the folder. */
  before?: Map<string, number> | undefined;
  /** The paths of the files that Vite wrote. */
  built: Set<string>;
}

/**
 * Removes the source maps of this build that a plugin wrote to the output folder by itself, for
 * example with a service worker. The other maps stay: the files of `publicDir`, the files from
 * before the build, and the maps that a plugin copied from a package. `left` has the maps that it
 * could not read or delete, and `others` has the maps that are not of this build. `old` has the maps
 * from before the build, if the build wrote the map again, or only its script.
 */
export function removeMaps(
  folder: string,
  { since, publicDir, skip, built, before }: Late,
): { removed: number; left: string[]; others: string[]; old: string[] } {
  let removed = 0;
  const old: string[] = [];
  const left: string[] = [];
  const others: string[] = [];

  const clean = (file: string) => {
    const time = statSync(file).mtimeMs;
    const last = before?.get(file);
    if (last !== undefined) {
      const isNew = time !== last || statSync(file.slice(0, -4)).mtimeMs >= since;
      // A map that the plugin cannot read is in the list too.
      const text = isNew ? attempt(() => readFileSync(file, "utf8")) : "";
      if (text === undefined || isSourceMap(file, () => text)) old.push(file);
      return;
    }
    if (time < since) return;
    if (publicDir && existsSync(join(publicDir, relative(folder, file)))) return;
    const content = attempt(() => readFileSync(file, "utf8"));
    if (content === undefined) {
      // Another program can use the file, or it can be gone.
      if (existsSync(file)) left.push(file);
      return;
    }
    if (!isSourceMap(file, () => content)) return;
    if (!attempt(() => isOfThisBuild(JSON.parse(content), dirname(file), built))) {
      others.push(file);
      return;
    }
    try {
      rmSync(file);
      removed++;
    } catch {
      left.push(file);
    }
  };
  const visit = (path: string) => {
    for (const entry of attempt(() => readdirSync(path, { withFileTypes: true })) ?? []) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) {
        if (!before && !skip.has(file)) visit(file);
      } else if (entry.isFile() && entry.name.endsWith(".map")) attempt(() => clean(file));
    }
  };
  visit(folder);
  return { removed, left, others, old };
}

/**
 * True when a source of the map is a file of this build, or a file of this computer with the same
 * text. A tool writes the paths from the folder of the map, or from the folder of the command. A
 * map that came with a package has the paths of the computer that made the package.
 */
function isOfThisBuild(map: any, folder: string, built: Set<string>): boolean {
  if (map?.sections) return map.sections.some((it: any) => isOfThisBuild(it?.map, folder, built));
  return (map?.sources ?? []).some((source: unknown, at: number) => {
    if (typeof source !== "string") return false;
    const text = map.sourcesContent?.[at];
    return [folder, process.cwd()].some((base) => {
      const path = attempt(() => pathOf(base, map.sourceRoot ?? "", source));
      if (!path) return false;
      // A second minifier reads a file of the build and writes to the same file.
      if (built.has(path)) return true;
      const found = attempt(() => readFileSync(path, "utf8"));
      return found !== undefined && (typeof text !== "string" || text === found);
    });
  });
}

/** The path of a source. Some tools write a `file:` URL. */
function pathOf(base: string, root: string, source: string): string {
  if (source.startsWith("file:")) return fileURLToPath(source);
  if (root.startsWith("file:")) return fileURLToPath(new URL(source, root.replace(/\/?$/, "/")));
  return resolve(base, root, source);
}

function attempt<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}
