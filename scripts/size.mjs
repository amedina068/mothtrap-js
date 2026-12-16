#!/usr/bin/env node
// Checks the gzip size of the default entry of each package (PLAN.md, section 4).
// Run it after `npm run build`.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const KIB = 1024;

const budgets = [
  { file: "browser/dist/index.js", limit: 8 * KIB, label: "@rustybar/browser (ESM)" },
  { file: "browser/dist/rustybar.iife.js", limit: 8 * KIB, label: "@rustybar/browser (IIFE)" },
  {
    file: "vue/dist/index.js",
    limit: 2 * KIB,
    label: "@rustybar/vue (ESM, on top of the browser SDK)",
    optional: true,
  },
  {
    file: "vue/dist/inertia.js",
    limit: 1 * KIB,
    label: "@rustybar/vue/inertia (ESM)",
    optional: true,
  },
];

let failed = false;
for (const budget of budgets) {
  let source;
  try {
    source = readFileSync(join(root, budget.file));
  } catch (error) {
    if (budget.optional) continue;
    throw error;
  }
  const size = gzipSync(source, { level: 9 }).length;
  const ok = size <= budget.limit;
  failed ||= !ok;
  console.log(
    `${ok ? "ok  " : "FAIL"} ${budget.label}: ${(size / KIB).toFixed(2)} KiB gzip, budget ${(budget.limit / KIB).toFixed(2)} KiB`,
  );
}
process.exit(failed ? 1 : 0);
