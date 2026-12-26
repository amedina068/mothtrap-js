import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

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
 * Removes the source maps of this build that a plugin wrote to the output folder by itself, for
 * example with a service worker. The other maps stay: the files of `publicDir`, the files from
 * before the build, and the maps that a plugin copied from a package.
 */
export function removeMaps(
  folder: string,
  { since, publicDir, skip }: { since: number; publicDir: string; skip: Set<string> },
): { removed: number; left: string[] } {
  let removed = 0;
  const left: string[] = [];

  const clean = (file: string) => {
    if (statSync(file).mtimeMs < since) return;
    if (publicDir && existsSync(join(publicDir, relative(folder, file)))) return;
    const content = readFileSync(file, "utf8");
    if (!isSourceMap(file, () => content)) return;
    if (!isOfThisBuild(JSON.parse(content), dirname(file))) return;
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
  return { removed, left };
}

/**
 * True when a source of the map is a file of this computer with the same text. A tool writes the
 * paths from the folder of the map, or from the folder of the command. A map that came with a
 * package has the paths of the computer that made the package.
 */
function isOfThisBuild(map: any, folder: string): boolean {
  return (map.sources ?? []).some((source: unknown, at: number) => {
    if (typeof source !== "string") return false;
    const text = map.sourcesContent?.[at];
    return [folder, process.cwd()].some((base) => {
      const found = attempt(() =>
        readFileSync(resolve(base, map.sourceRoot ?? "", source), "utf8"),
      );
      return found !== undefined && (typeof text !== "string" || text === found);
    });
  });
}

function attempt<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}
