import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  platform: "node",
  target: "node18",
  dts: true,
  sourcemap: true,
  clean: true,
  minify: false,
  // dist/index.js and dist/index.cjs, as in the other packages.
  fixedExtension: false,
});
