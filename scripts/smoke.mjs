#!/usr/bin/env node
// Proves that the packed @mothtrap/node sends its events on the Node that runs this script.
// The tests need a newer Node than the package does. Run it in a folder that has the
// package installed:
//
//   node <repository>/scripts/smoke.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer, get } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

const events = [];
const listen = (handler) =>
  new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
const urlOf = (server) => `http://127.0.0.1:${server.address().port}`;

// A server that accepts each batch.
const mothtrap = await listen(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const text = request.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body;
  const { items } = JSON.parse(text.toString());
  events.push(...items.map((item) => ({ id: item.id, ...item.data })));
  response.writeHead(202, { "content-type": "application/json", "mothtrap-protocol": "1" });
  response.end(JSON.stringify({ items: items.map(({ id }) => ({ id, status: "accepted" })) }));
});

const require = createRequire(join(process.cwd(), "smoke.cjs"));
const main = require.resolve("@mothtrap/node");
const esm = pathToFileURL(join(main, "..", "index.js")).href;

for (const [format, Mothtrap] of [
  ["CommonJS", require(main)],
  ["ESM", await import(esm)],
]) {
  events.length = 0;
  Mothtrap.init({
    ...{ url: urlOf(mothtrap), key: `mts_${"0".repeat(32)}`, environment: "test" },
    globalHandlers: false,
  });
  Mothtrap.captureException(new TypeError("an exception"));
  Mothtrap.captureMessage("a message");
  const app = await listen(
    Mothtrap.wrapRequestHandler((_request, response) => {
      console.error("login failed", JSON.stringify({ password: "hunter2" }));
      Mothtrap.captureException(new Error("in a request"));
      response.end();
    }),
  );
  await new Promise((resolve, reject) => {
    const request = get(`${urlOf(app)}/orders/7`, { agent: false }, (response) =>
      response.resume().on("end", resolve),
    );
    request.on("error", reject);
  });
  assert.equal(await Mothtrap.flush(5000), true, "the queue is empty");
  await Mothtrap.close(1000);
  app.close();

  const [exception, message, inRequest] = events;
  assert.equal(events.length, 3, `3 events arrive, not ${events.length}`);
  for (const { id } of events) assert.match(id, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab]/);
  assert.equal(exception.exceptions[0].type, "TypeError");
  assert.equal(message.message.formatted, "a message");
  assert.equal(inRequest.exceptions[0].message, "in a request");
  assert.match(inRequest.request.url, /\/orders\/7$/);
  assert.deepEqual(
    inRequest.breadcrumbs.map((crumb) => crumb.message),
    ['login failed {"password":"[Filtered]"}'],
  );
  console.log(`ok   Node ${process.version}, ${format}: 3 events arrived`);
}
mothtrap.close();

// An app can log a stack overflow as its first line. After init, its stderr continues to work.
const overflow = `require(${JSON.stringify(main)}).init({ url: "http://127.0.0.1:9", key: "mts_${"0".repeat(32)}" });
  const dive = () => { try { dive(); } catch (error) { console.error("caught", error.message); } };
  dive();
  setTimeout(() => { process.stderr.write("the last line"); process.exit(0); }, 10);`;
const { stderr } = spawnSync(process.execPath, ["-e", overflow], { encoding: "utf8" });
assert.match(stderr, /the last line$/);
console.log(`ok   Node ${process.version}: stderr works after a stack overflow`);
