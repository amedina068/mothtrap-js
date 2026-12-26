#!/usr/bin/env node
// Makes sure that all the packages have the same version in each place, and
// that each CHANGELOG has a section for it.
//
//   node scripts/check-versions.mjs          checks that the versions match
//   node scripts/check-versions.mjs 0.2.0    checks the version for a release
//
// A new package has no released section in its CHANGELOG until its first
// release. Without a version argument, its CHANGELOG needs only "## [Unreleased]".
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const match = (path, pattern) => {
  const found = pattern.exec(read(path));
  if (!found) throw new Error(`${path} has no version that matches ${pattern}.`);
  return found[1];
};

const vue = JSON.parse(read("vue/package.json"));
const react = JSON.parse(read("react/package.json"));
const node = JSON.parse(read("node/package.json"));
const places = [
  ["browser/package.json", JSON.parse(read("browser/package.json")).version],
  ["browser/src/version.ts", match("browser/src/version.ts", /SDK_VERSION = "([^"]+)"/)],
  ["vue/package.json", vue.version],
  ["vue/src/version.ts", match("vue/src/version.ts", /SDK_VERSION = "([^"]+)"/)],
  [
    "the dependency of vue/package.json on @mothtrap/browser",
    vue.dependencies["@mothtrap/browser"],
  ],
  ["react/package.json", react.version],
  ["react/src/version.ts", match("react/src/version.ts", /SDK_VERSION = "([^"]+)"/)],
  [
    "the dependency of react/package.json on @mothtrap/browser",
    react.dependencies["@mothtrap/browser"],
  ],
  ["node/package.json", node.version],
  ["node/src/version.ts", match("node/src/version.ts", /SDK_VERSION = "([^"]+)"/)],
  ["vite/package.json", JSON.parse(read("vite/package.json")).version],
  ["vite/src/version.ts", match("vite/src/version.ts", /PLUGIN_VERSION = "([^"]+)"/)],
];
const changelogs = [
  "browser/CHANGELOG.md",
  "vue/CHANGELOG.md",
  "react/CHANGELOG.md",
  "node/CHANGELOG.md",
  "vite/CHANGELOG.md",
];

const release = process.argv[2];
const expected = release ?? places[0][1];
let failed = false;
for (const [place, version] of places) {
  if (version !== expected) {
    console.error(`${place} has version ${version}. Expected ${expected}.`);
    failed = true;
  }
}
for (const path of changelogs) {
  const text = read(path);
  const unreleasedPackage = !/^## \[\d/m.test(text) && text.includes("## [Unreleased]");
  if (!release && unreleasedPackage) continue;
  if (!text.includes(`## [${expected}]`)) {
    console.error(`${path} has no section "## [${expected}]".`);
    failed = true;
  }
}
if (!failed) console.log(`The JS packages have the version ${expected}.`);
process.exit(failed ? 1 : 0);
