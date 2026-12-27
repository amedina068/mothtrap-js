#!/usr/bin/env node
// Packs @mothtrap/vite and builds a real app with it, as a person does on this computer: the
// folder has a space, the token comes from the login file of the CLI, and `vite build` runs in
// its own process. Run it after `npm run build --workspace vite`, on Node 22.18 or later:
//
//   node scripts/smoke-vite.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeServer } from "../vite/test/server.ts";

const repository = join(dirname(fileURLToPath(import.meta.url)), "..");
// On Windows, the temporary folder can have a short name such as RUNNER~1.
const base = realpathSync.native(mkdtempSync(join(tmpdir(), "mothtrap-smoke-")));
const app = join(base, "my shop");
const windows = process.platform === "win32";

/** Runs one npm command. On Windows, npm is a script, so it needs the shell. */
function npm(folder, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(`npm ${args}`, { cwd: folder, env, shell: true });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code) reject(new Error(`npm ${args} ended with ${code}.\n${output}`));
      else resolve(output);
    });
  });
}

const server = await new FakeServer().listen();
try {
  cpSync(join(repository, "vite/test/app"), app, { recursive: true });
  await npm(repository, `pack --workspace vite --pack-destination "${base}"`);
  const [tarball] = readdirSync(base).filter((name) => name.endsWith(".tgz"));
  const { version } = JSON.parse(
    readFileSync(join(repository, "node_modules/vite/package.json"), "utf8"),
  );
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({ private: true, type: "module", scripts: { build: "vite build" } }),
  );
  await npm(app, `install --no-audit --no-fund ../${tarball} vite@${version}`);

  // A plugin that writes a map by itself after the build, as a service worker plugin does.
  writeFileSync(
    join(app, "vite.config.js"),
    `import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import mothtrap from "@mothtrap/vite";

const late = {
  name: "late",
  closeBundle() {
    const map = { version: 3, sources: [pathToFileURL("src/label.js").href], mappings: "" };
    writeFileSync("dist/late.js.map", JSON.stringify(map));
  },
};
export default { plugins: [mothtrap(), late] };
`,
  );

  // The login file is where the CLI writes it on this system.
  const config = windows ? join(base, "AppData", "Roaming") : join(base, ".config");
  mkdirSync(join(config, "mothtrap"), { recursive: true });
  writeFileSync(
    join(config, "mothtrap", "config.toml"),
    `url = "${server.url}"\ntoken = "${server.token}"\n`,
  );
  const env = {
    ...process.env,
    ...(windows ? { APPDATA: config } : { HOME: base }),
    NO_COLOR: "1",
  };
  for (const name of Object.keys(env))
    if (/^(CI|XDG_CONFIG_HOME|MOTHTRAP_.*)$/i.test(name)) delete env[name];

  for (const counts of ["3 new, 0 unchanged", "0 new, 3 unchanged"]) {
    const output = await npm(app, "run build", env);
    const lines = output.split(/\r?\n/).filter((line) => line.includes("[mothtrap]"));
    assert.deepEqual(lines, [
      "[mothtrap] Removed 1 source map that another plugin put in the output.",
      `[mothtrap] The source maps are on ${server.url} (${counts}).`,
    ]);
    const files = readdirSync(join(app, "dist"), { recursive: true }).map(String);
    assert.deepEqual(
      files.filter((name) => name.endsWith(".map")),
      [],
    );
  }

  const [upload, ...others] = server.uploads();
  assert.deepEqual(others, []);
  assert.equal(upload.prefix, "~/assets/");
  for (const { name, map } of upload.files) {
    const code = readFileSync(join(app, "dist/assets", name.slice(0, -4)), "utf8");
    assert.ok(code.includes(`//# debugId=${map.debugId}`), name);
    // The server shows these paths, so they are the same on each system.
    for (const source of map.sources) assert.match(source, /^(\.\.\/)+src\/[\w.]+$/);
  }
  console.log(
    `The packed @mothtrap/vite works on ${process.platform} with Node ${process.version}.`,
  );
} finally {
  await server.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
