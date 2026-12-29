import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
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

/**
 * The folders of the app where a plugin can write outside an output folder: `publicDir`, and the
 * folders between the output and the app, for example `public` for `public/build`.
 */
export function foldersNear(output: string, root: string, publicDir: string): string[] {
  const near = publicDir ? [resolve(publicDir)] : [];
  for (let folder = dirname(output); ; folder = dirname(folder)) {
    const path = relative(root, folder);
    if (!path || path.startsWith("..") || isAbsolute(path)) return near;
    near.push(folder);
  }
}

/**
 * The source maps in a folder, but not in the folders in it, that are new, or that are next to a new
 * script. `isOld` is true for a map from before the build. The plugin never deletes them, because
 * another tool can write there.
 */
export function newMaps(folder: string, since: number): { file: string; isOld: boolean }[] {
  const isNew = (file: string) => attempt(() => statSync(file).mtimeMs >= since) === true;
  return (attempt(() => readdirSync(folder)) ?? []).flatMap((name) => {
    const file = join(folder, name);
    if (!name.endsWith(".map")) return [];
    const isOld = !isNew(file);
    if (isOld && !isNew(file.slice(0, -4))) return [];
    // A map that the plugin cannot read is also in the list.
    const text = attempt(() => readFileSync(file, "utf8"));
    return text === undefined || isSourceMap(name, () => text) ? [{ file, isOld }] : [];
  });
}

interface Late {
  since: number;
  publicDir: string;
  skip: Set<string>;
  /** The paths of the files that Vite wrote. */
  built: Set<string>;
}

/**
 * Removes the source maps of this build that a plugin wrote to the output folder by itself, for
 * example with a service worker. The other maps stay: the files of `publicDir`, the files from
 * before the build, and the maps that a plugin copied from a package. `left` has the maps that it
 * could not read or delete, and `others` has the maps that are not of this build.
 */
export function removeMaps(
  folder: string,
  { since, publicDir, skip, built }: Late,
): { removed: number; left: string[]; others: string[] } {
  let removed = 0;
  const left: string[] = [];
  const others: string[] = [];

  const clean = (file: string) => {
    if (statSync(file).mtimeMs < since) return;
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
        if (!skip.has(file)) visit(file);
      } else if (entry.isFile() && entry.name.endsWith(".map")) attempt(() => clean(file));
    }
  };
  visit(folder);
  return { removed, left, others };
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
