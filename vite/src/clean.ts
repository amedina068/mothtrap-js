import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";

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
 * Removes the source maps that a plugin wrote to the output folder by itself, for example with a
 * service worker. The files of `publicDir` and the files from before the build stay.
 */
export function removeMaps(
  folder: string,
  { since, publicDir, skip }: { since: number; publicDir: string; skip: Set<string> },
): void {
  const visit = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) {
        if (!skip.has(file)) visit(file);
      } else if (
        entry.isFile() &&
        entry.name.endsWith(".map") &&
        statSync(file).mtimeMs >= since &&
        !(publicDir && existsSync(join(publicDir, relative(folder, file)))) &&
        isSourceMap(file, () => readFileSync(file, "utf8"))
      )
        rmSync(file);
    }
  };
  if (existsSync(folder)) visit(folder);
}
