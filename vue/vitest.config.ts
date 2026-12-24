import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The tests run the code of the browser build.
  define: { MOTHTRAP_BROWSER: "true" },
  resolve: {
    // The tests use the source of @mothtrap/browser, so no build is needed.
    alias: {
      "@mothtrap/browser": fileURLToPath(new URL("../browser/src/index.ts", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.ts"],
    restoreMocks: true,
  },
});
