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
  { file: "browser/dist/index.js", limit: 12.8 * KIB, label: "@mothtrap/browser (ESM)" },
  { file: "browser/dist/mothtrap.iife.js", limit: 12.8 * KIB, label: "@mothtrap/browser (IIFE)" },
  {
    file: "vue/dist/index.js",
    limit: 2 * KIB,
    label: "@mothtrap/vue (ESM, on top of the browser SDK)",
    optional: true,
  },
  {
    file: "vue/dist/inertia.js",
    limit: 1 * KIB,
    label: "@mothtrap/vue/inertia (ESM)",
    optional: true,
  },
  {
    file: "react/dist/index.js",
    limit: 2 * KIB,
    label: "@mothtrap/react (ESM, on top of the browser SDK)",
    optional: true,
  },
  {
    file: "react/dist/inertia.js",
    limit: 1 * KIB,
    label: "@mothtrap/react/inertia (ESM)",
    optional: true,
  },
  // A server package is not minified, so its stack traces stay readable. It
  // has a looser budget than the browser packages. About 26 KiB are the PII rules of
  // the Mothtrap server (core/src/scrub), so that no credential leaves the app.
  { file: "node/dist/index.js", limit: 63 * KIB, label: "@mothtrap/node (ESM, not minified)" },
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
