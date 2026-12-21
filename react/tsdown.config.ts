import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts", "src/inertia.ts"],
  format: ["esm", "cjs"],
  platform: "browser",
  target: "es2020",
  dts: true,
  sourcemap: true,
  clean: true,
  minify: true,
  external: ["react", "@mothtrap/browser", "@inertiajs/react"],
});
