import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

// The tests never read the login of this computer.
const home = join(tmpdir(), "mothtrap-vite-no-home");

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    restoreMocks: true,
    unstubEnvs: true,
    env: {
      HOME: home,
      XDG_CONFIG_HOME: home,
      APPDATA: home,
      CI: "",
      MOTHTRAP_URL: "",
      MOTHTRAP_TOKEN: "",
      MOTHTRAP_PROJECT: "",
    },
    // Each test makes real builds.
    testTimeout: 60_000,
  },
});
