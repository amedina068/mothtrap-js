#!/usr/bin/env node
// Makes sure that the build of @mothtrap/react starts with "use client". A
// bundler can remove it, and then a Next.js server component cannot import the
// package. Run it after `npm run build`.
import { readFileSync } from "node:fs";

for (const name of ["index.js", "index.cjs"]) {
  const code = readFileSync(new URL(`../react/dist/${name}`, import.meta.url), "utf8");
  if (!code.startsWith('"use client";') || /export\s*\*\s*from/.test(code)) {
    console.error(`react/dist/${name} must start with "use client" and have no "export *".`);
    process.exitCode = 1;
  }
}
