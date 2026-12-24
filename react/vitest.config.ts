import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // The tests run the code of the browser build.
  define: { MOTHTRAP_BROWSER: "true" },
  resolve: {
    // The tests use the source of @mothtrap/browser, so no build is needed.
    alias: {
      "@mothtrap/browser": root("../browser/src/index.ts"),
    },
  },
  test: {
    environment: "jsdom",
    restoreMocks: true,
    projects: [
      // React 19 from the devDependencies of this package.
      { extends: true, test: { name: "react-19", include: ["test/**/*.test.{ts,tsx}"] } },
      // React 18 from the devDependencies of the root package.
      {
        extends: true,
        resolve: {
          alias: {
            react: root("../node_modules/react"),
            "react-dom": root("../node_modules/react-dom"),
          },
        },
        test: { name: "react-18", include: ["test/boundary.test.tsx", "test/dedupe.test.tsx"] },
      },
    ],
  },
});
