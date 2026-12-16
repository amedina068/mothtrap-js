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
    entry: { rustybar: "src/index.ts" },
    format: ["iife"],
    globalName: "Rustybar",
    platform: "browser",
    target: "es2020",
    sourcemap: true,
    minify: true,
    outExtensions: () => ({ js: ".js" }),
  },
]);
