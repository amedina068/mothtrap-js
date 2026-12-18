import { defineConfig } from "tsdown";

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm", "cjs"],
    platform: "browser",
    target: "es2020",
    dts: true,
    sourcemap: true,
    clean: true,
    minify: true,
  },
  {
    entry: { mothtrap: "src/index.ts" },
    format: ["iife"],
    globalName: "Mothtrap",
    platform: "browser",
    target: "es2020",
    sourcemap: true,
    minify: true,
    outExtensions: () => ({ js: ".js" }),
  },
]);
