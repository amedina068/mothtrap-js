import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { removeMaps } from "../src/clean";

const first = process.cwd();
let base: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "mothtrap-clean-")));
});
afterEach(() => {
  process.chdir(first);
  rmSync(base, { recursive: true, force: true });
});

const write = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
/** Writes one map with this source, and tells if it stays. */
const stays = (root: string, source: string, text: string | null = "gone") => {
  const file = join(root, "dist/assets/a.js.map");
  const map = { version: 3, sources: [null, source], sourcesContent: [null, text], mappings: "" };
  write(file, JSON.stringify(map));
  return check(root, file);
};
const check = (root: string, file: string) => {
  const { removed, left, others } = removeMaps(join(root, "dist"), {
    since: 0,
    built: new Set([join(root, "dist/assets/app.js")]),
    publicDir: "",
    skip: new Set(),
  });
  expect(left).toEqual([]);
  expect(removed).toBe(existsSync(file) ? 0 : 1);
  expect(others).toEqual(existsSync(file) ? [file] : []);
  return existsSync(file);
};

test("a source on this computer needs the same text, if the map has the text", () => {
  const root = join(base, "app");
  write(join(root, "src/a.js"), "a");
  process.chdir(root);
  expect(stays(root, "../../src/a.js", "a")).toBe(false);
  expect(stays(root, "src/a.js", "a")).toBe(false);
  expect(stays(root, "src/a.js", null)).toBe(false);
  expect(stays(root, "src/a.js", "another a")).toBe(true);
  expect(stays(root, "src/b.js", null)).toBe(true);
  expect(stays(root, "webpack://shop/./src/a.js", "a")).toBe(true);
});

test("reads a file URL, the sections of a map, and a map of a file of this build", () => {
  const root = join(base, "my app");
  const file = join(root, "dist/assets/a.js.map");
  write(join(root, "src/a.scss"), "a");
  const url = pathToFileURL(join(root, "src/a.scss")).href;
  expect(stays(root, url, "a")).toBe(false);
  expect(stays(root, url, "another a")).toBe(true);
  expect(stays(root, "file://other-computer/a.scss", "a")).toBe(true);
  // A second minifier read the file of the build, and wrote its new code to it.
  expect(stays(root, "app.js", "old code")).toBe(false);

  const map = {
    version: 3,
    sourceRoot: pathToFileURL(join(root, "src")).href,
    sources: ["a.scss"],
  };
  write(file, JSON.stringify(map));
  expect(check(root, file)).toBe(false);
  const section = { offset: { line: 0, column: 0 }, map };
  write(file, JSON.stringify({ version: 3, sections: [section] }));
  expect(check(root, file)).toBe(false);
  write(file, JSON.stringify({ version: 3, sections: [{ ...section, map: { sources: ["b"] } }] }));
  expect(check(root, file)).toBe(true);
  write(file, JSON.stringify({ version: 3, sections: [{ map: { sources: "b" } }] }));
  expect(check(root, file)).toBe(true);
});

// On macOS, the temporary folder is a link: /var is /private/var. A container can build in it.
test.skipIf(process.platform === "win32")("works in a temporary folder that is a link", () => {
  write(join(base, "private/var/0a1b/sw.js"), "sw");
  symlinkSync(join(base, "private/var"), join(base, "var"));
  for (const name of ["app", "private/var/app", "var/app"]) {
    const root = join(base, name);
    mkdirSync(root, { recursive: true });
    process.chdir(root);
    // The command has the real path of its folder.
    const command = process.cwd();
    for (const folder of ["private/var", "var"]) {
      const source = join(base, folder, "0a1b/sw.js");
      expect(stays(root, relative(command, source), "sw")).toBe(false);
    }
    expect(stays(root, "../src/a.js")).toBe(true);
    expect(stays(root, "../../lib/a.js")).toBe(true);
  }
});
