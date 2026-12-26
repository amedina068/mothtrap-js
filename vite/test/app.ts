import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as vite8 from "vite";
import * as vite5 from "vite5";
import * as vite6 from "vite6";
import * as vite7 from "vite7";
import { afterAll } from "vitest";
import mothtrap, { type MothtrapOptions } from "../src/index";

const fixture = join(dirname(fileURLToPath(import.meta.url)), "app");

/** Each supported version of Vite. Version 8 uses Rolldown, and the others use Rollup. */
export const VERSIONS = [
  ["5", vite5],
  ["6", vite6],
  ["7", vite7],
  ["8", vite8],
] as unknown as [version: string, vite: typeof vite8][];

const folders: string[] = [];
afterAll(() => {
  process.chdir(tmpdir());
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A new folder with a small app: an entry, a shared file, a lazy chunk, a worker and a style. */
export function makeApp(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mothtrap-vite-")));
  folders.push(root);
  cpSync(fixture, root, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  return root;
}

/** Changes one file of the app. */
export function change(root: string, name: string, edit: (code: string) => string): void {
  const path = join(root, name);
  writeFileSync(path, edit(readFileSync(path, "utf8")));
}

/** The files of a folder, by their path with slashes. */
export function filesOf(folder: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join((entry as any).parentPath ?? (entry as any).path, entry.name);
    out[relative(folder, path).split(sep).join("/")] = readFileSync(path, "utf8");
  }
  return out;
}

export interface Build {
  files: Record<string, string>;
  /** The lines that the plugin printed, with their level. */
  lines: string[];
  /** All the output of the build. */
  output: string;
}

/** Builds the app one time, as `vite build` does. */
export async function build(
  vite: typeof vite8,
  root: string,
  {
    options,
    plugins = true,
    ...config
  }: Omit<vite8.InlineConfig, "plugins"> & {
    options?: MothtrapOptions;
    plugins?: vite8.PluginOption[] | boolean;
  } = {},
): Promise<Build> {
  const all: string[] = [];
  const log = (level: string) => (text: string) => void all.push(`${level}: ${text}`);
  const logger = {
    ...vite8.createLogger("silent"),
    hasWarned: false,
    info: log("info"),
    warn: log("warn"),
    warnOnce: log("warn"),
    error: log("error"),
  };
  // People run the build in the folder of the app. Vite uses it for the paths of a worker map.
  process.chdir(root);
  const own = plugins === false ? [] : [mothtrap(options)];
  await vite.build({
    root,
    configFile: false,
    customLogger: logger,
    ...config,
    plugins: Array.isArray(plugins) ? [...own, ...plugins] : own,
  });
  const out = join(root, config.build?.outDir ?? "dist");
  return {
    files: filesOf(out),
    lines: all.filter((line) => line.includes("[mothtrap]")),
    output: all.join("\n"),
  };
}
