import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  cpSync,
  existsSync,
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
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import * as vite8 from "vite";
import * as vite5 from "vite5";
import * as vite6 from "vite6";
import * as vite7 from "vite7";
import { afterAll, expect } from "vitest";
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
  // On Windows, the temporary folder can have a short name such as RUNNER~1. Vite needs the long
  // name.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "mothtrap-vite-")));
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

/**
 * Makes a file impossible to delete, or also to read, as a program that uses it does on Windows.
 */
export async function hold(
  file: string,
  what: "delete" | "read" = "delete",
): Promise<() => Promise<void>> {
  if (process.platform !== "win32") {
    if (what === "read") {
      chmodSync(file, 0);
      return async () => {
        if (existsSync(file)) chmodSync(file, 0o600);
      };
    }
    chmodSync(dirname(file), 0o500);
    return async () => chmodSync(dirname(file), 0o700);
  }
  const share = what === "read" ? "None" : "Read";
  const open = `$file = [IO.File]::Open('${file}', 'Open', 'Read', '${share}'); 'open'; Start-Sleep 60`;
  const program = spawn("powershell", ["-NoProfile", "-Command", open]);
  // A test can free the file two times, and the event comes only one time.
  const end = once(program, "exit");
  await once(program.stdout, "data");
  return async () => {
    program.kill();
    await end;
  };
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

/** The original place of a text of a minified file. */
export function placeOf(code: string, text: string, map: any) {
  const before = code.slice(0, code.indexOf(text)).split("\n");
  const { source, line } = originalPositionFor(new TraceMap(map), {
    line: before.length,
    column: before.at(-1)!.length,
  });
  return `${source?.replace(/^(\.\.\/)+/, "")}:${line}`;
}

export interface Build {
  files: Record<string, string>;
  /** The lines that the plugin printed, with their level. */
  lines: string[];
  /** All the output of the build. */
  output: string;
}

/** A path as the plugin shows it: with the separator of the system. */
export const shown = (path: string) => path.split("/").join(sep);

/** The files of the tests that are not the maps of the build. */
const KEPT = ["vendor.js.map", "level.map", "old.js.map", "locked/open.js.map"];

/** Builds the app one time, as `vite build` does. */
export async function build(
  vite: typeof vite8,
  root: string,
  {
    options,
    plugins = true,
    after,
    ...config
  }: Omit<vite8.InlineConfig, "plugins"> & {
    options?: MothtrapOptions;
    plugins?: vite8.PluginOption[] | boolean;
    /** Runs before the helper reads the output. */
    after?: () => unknown;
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
  await after?.();
  const files = filesOf(join(root, config.build?.outDir ?? "dist"));
  // Without build.sourcemap, no source of the app goes to the output.
  if (own.length && config.build?.sourcemap === undefined) {
    const maps = Object.entries(files).filter(
      ([name, content]) => name.endsWith(".map") || content.includes("sourcesContent"),
    );
    expect(
      maps
        .map(([name]) => name)
        .filter((name) => !KEPT.includes(name) && !name.startsWith("copied")),
    ).toEqual([]);
  }
  return {
    files,
    lines: all.filter((line) => line.includes("[mothtrap]")),
    output: all.join("\n"),
  };
}
