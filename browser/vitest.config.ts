import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    globalSetup: ["./test/global-setup.ts"],
    include: ["test/**/*.test.ts"],
    restoreMocks: true,
  },
});
