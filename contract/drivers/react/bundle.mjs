// Bundles the React app of the contract driver with React 19 (the production
// build) and the build of @mothtrap/react. React has no ESM build for an
// import map, so the driver serves one bundle. Run it after `npm run build`.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "tsdown";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../..");

await build({
  config: false,
  entry: { app: join(here, "static/app.mjs") },
  outDir: join(here, "dist"),
  format: ["iife"],
  platform: "browser",
  target: "es2020",
  dts: false,
  clean: true,
  minify: false,
  sourcemap: false,
  deps: { alwaysBundle: [/.*/] },
  // One copy of React 19: the copy of the react workspace.
  alias: {
    react: join(repo, "react/node_modules/react"),
    "react-dom": join(repo, "react/node_modules/react-dom"),
    "@mothtrap/react": join(repo, "react/dist/index.js"),
  },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  logLevel: "warn",
});
