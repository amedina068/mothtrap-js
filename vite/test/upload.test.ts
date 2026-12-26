import { createHash } from "node:crypto";
import type { Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Settings } from "../src/settings";
import { LIMITS, type Limits, type MapFile, upload } from "../src/upload";
import { FakeServer } from "./server";

let server: FakeServer;
beforeEach(async () => {
  server = await new FakeServer().listen();
});
afterEach(() => server.close());

const id = (at: number) => `00000000-0000-5000-8000-${String(at).padStart(12, "0")}`;
const maps = (count: number, extra = ""): MapFile[] =>
  Array.from({ length: count }, (_, at) => ({
    file: `build/assets/file-${at}.js`,
    debugId: id(at),
    content: Buffer.from(JSON.stringify({ version: 3, debugId: id(at), extra })),
  }));
const settings = (more: Partial<Settings> = {}): Settings => ({
  url: server.url,
  token: server.token,
  login: true,
  project: "shop",
  ...more,
});
const send = (files: MapFile[], more: Partial<Settings> = {}, limits?: Partial<Limits>) =>
  upload(files, (folder) => `~/${folder}`, settings(more), { ...LIMITS, ...limits });

test("asks which maps are missing, and sends only these maps", async () => {
  const files = maps(3);
  expect(await send(files)).toEqual({ sent: 3, known: 0 });
  expect(server.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
    "GET /me",
    "POST /projects/shop/source-maps/missing",
    "POST /projects/shop/source-maps",
  ]);
  const asked = JSON.parse(server.requests[1]!.body.toString());
  expect(asked.maps[1]).toEqual({
    debug_id: id(1),
    sha256: createHash("sha256").update(files[1]!.content).digest("hex"),
  });
  const [first] = server.uploads();
  expect(first).toMatchObject({ prefix: "~/build/assets/", release: false });
  expect(first!.files[2]).toEqual({
    name: "file-2.js.map",
    map: { version: 3, debugId: id(2), extra: "" },
  });
  expect(server.requests[2]!.headers).toMatchObject({
    authorization: `Bearer ${server.token}`,
    "user-agent": expect.stringMatching(/^mothtrap-vite\/\d/),
  });

  files[1]!.content = Buffer.from(JSON.stringify({ debugId: id(1), changed: true }));
  expect(await send(files)).toEqual({ sent: 1, known: 2 });
});

test("sends at most 20 maps in a request, and one folder in a request", async () => {
  const files = maps(45);
  files.push({ ...maps(46)[45]!, file: "worker.js" });
  expect(await send(files)).toEqual({ sent: 46, known: 0 });
  expect(server.uploads().map(({ prefix, files }) => [prefix, files.length])).toEqual([
    ["~/build/assets/", 20],
    ["~/build/assets/", 20],
    ["~/build/assets/", 5],
    ["~/", 1],
  ]);
});

test("a request has at most 48 MiB of maps", async () => {
  const files = maps(3, "x".repeat(20 * 1024 * 1024));
  expect(await send(files)).toEqual({ sent: 3, known: 0 });
  expect(server.uploads().map(({ files }) => files.length)).toEqual([2, 1]);
});

test("asks for 1,000 ids in each request", async () => {
  server.reply = (_, path) =>
    path.endsWith("/missing") ? { status: 200, body: { data: { missing: [] } } } : undefined;
  expect(await send(maps(1001))).toEqual({ sent: 0, known: 1001 });
  const asked = server.requests.filter(({ path }) => path.endsWith("/missing"));
  expect(asked.map(({ body }) => JSON.parse(body.toString()).maps.length)).toEqual([1000, 1]);
});

test("finds the project when the token sees only one", async () => {
  await send(maps(1), { project: undefined });
  expect(server.requests.at(-1)!.path).toBe("/projects/7/source-maps");

  server.projects.push({ id: 8, slug: "blog" });
  await expect(send(maps(1), { project: undefined })).rejects.toThrow(
    'Set the project in .mothtrap.json, for example {"project": "shop"}. Your projects: shop, blog.',
  );
  server.projects = [];
  await expect(send(maps(1), { project: undefined })).rejects.toThrow(
    "Your login sees no project. Make a project first.",
  );
});

test("a project with an organization is one part of the path", async () => {
  server.projects = [{ id: 1, slug: "acme/shop" }];
  await send(maps(1), { project: "acme/shop" });
  expect(server.requests.at(-1)!.path).toBe("/projects/acme%2Fshop/source-maps");
});

test("a bad token, an unknown project and an old server have different texts", async () => {
  await expect(send(maps(1), { token: "bad" })).rejects.toThrow(
    `${server.url} refused the API token. Run: npx @mothtrap/cli auth login --url ${server.url}`,
  );
  await expect(send(maps(1), { token: "bad", login: false })).rejects.toThrow(
    `${server.url} refused the API token. Put a new token in MOTHTRAP_TOKEN.`,
  );
  await expect(send(maps(1), { project: "shpo" })).rejects.toThrow(
    'Your login sees no project "shpo". Your projects: shop.',
  );
  server.version = "0.11.0";
  await expect(send(maps(1))).rejects.toThrow(
    "The Mothtrap server is too old. Update it to 0.12.0 or later.",
  );
  await expect(send(maps(1), { project: "shpo" })).rejects.toThrow('no project "shpo"');
});

test.each([
  [403, { message: "This token needs releases:write." }, "It needs the ability releases:write"],
  [500, "", "answered HTTP 500. To upload the maps, run the build again."],
])("gives the reason of HTTP %i", async (status, body, text) => {
  server.reply = (_, path) => (path.endsWith("/source-maps") ? { status, body } : undefined);
  await expect(send(maps(1))).rejects.toThrow(text);
});

test("tells how many maps are on the server when a later request fails", async () => {
  let count = 0;
  server.reply = (_, path) =>
    path.endsWith("/source-maps") && ++count === 2 ? { status: 503 } : undefined;
  await expect(send(maps(45))).rejects.toThrow("20 of 45 maps are on the server.");
  expect(count).toBe(2);
});

/** The answer of a server that refuses each request with one of these maps. */
const refuse =
  (status: number, ...bad: number[]) =>
  (_: string, path: string, body: Buffer) =>
    path.endsWith("/source-maps") && bad.some((at) => body.includes(`file-${at}.js.map`))
      ? { status, body: { errors: { "files.0": ["The map is not valid."] } } }
      : undefined;

test("one map that the server refuses does not stop the others", async () => {
  server.reply = refuse(422, 3, 30);
  expect(await send(maps(45))).toEqual({
    sent: 43,
    known: 0,
    refused: 2,
    reason:
      "The first one is build/assets/file-3.js.map. The answer of the Mothtrap server: The map is not valid.",
  });
  // Two groups with a bad map, their 40 maps, and the last group.
  expect(server.uploads()).toHaveLength(43);

  server.reply = refuse(413, 1);
  server.stored.clear();
  expect(await send(maps(3))).toMatchObject({
    sent: 2,
    refused: 1,
    reason:
      "The first one is build/assets/file-1.js.map. The proxy of the Mothtrap server refused its size. Set the body limit of the proxy to 50 MiB.",
  });
});

test("a map that is too large does not go", async () => {
  const [large, small] = maps(2) as [MapFile, MapFile];
  large.content = Buffer.alloc(48 * 1024 * 1024 + 1, " ");
  expect(await send([large, small])).toEqual({
    sent: 1,
    known: 0,
    refused: 1,
    reason: "The first one is build/assets/file-0.js.map. It is larger than 48 MiB.",
  });
  expect(server.uploads().map(({ files }) => files.map(({ name }) => name))).toEqual([
    ["file-1.js.map"],
  ]);
});

test("a token that stops working stops the upload", async () => {
  let count = 0;
  server.reply = (_, path) =>
    path.endsWith("/source-maps") && ++count === 2 ? { status: 403 } : undefined;
  await expect(send(maps(45))).rejects.toThrow("20 of 45 maps are on the server.");
  expect(count).toBe(2);
});

test("never sends the token to another address", async () => {
  const other = await new FakeServer().listen();
  server.reply = () => ({ status: 302, headers: { location: `${other.url}/api/v1/me` } });
  await expect(send(maps(1))).rejects.toThrow(
    `sends to another address (${other.url}/api/v1/me). Set MOTHTRAP_URL to the final address.`,
  );
  expect(other.requests).toEqual([]);
  await other.close();
});

test("a page of another product is not a Mothtrap server", async () => {
  server.reply = () => ({ status: 200, body: "<html>" });
  await expect(send(maps(1))).rejects.toThrow("is not a Mothtrap server. Correct the URL.");
});

test("stops when the server is down or does not answer", async () => {
  server.reply = () => "hang";
  let start = Date.now();
  await expect(send(maps(1), {}, { first: 200 })).rejects.toThrow("did not answer in time");
  expect(Date.now() - start).toBeLessThan(2000);

  server.reply = (_, path) => (path === "/me" ? undefined : "hang");
  start = Date.now();
  await expect(send(maps(1), {}, { idle: 200 })).rejects.toThrow("does not answer");
  expect(Date.now() - start).toBeLessThan(2000);

  const { url } = server;
  await server.close();
  await expect(
    upload(maps(1), String, { url, token: "7|a", login: true, project: "shop" }),
  ).rejects.toThrow(`${url} is not available (ECONNREFUSED)`);
  await server.listen();
});

/** A slow connection in front of the server: `bytes` for each 20 ms. */
async function slowProxy(bytes: number): Promise<{ url: string; proxy: Server["close"] }> {
  const { createServer } = await import("node:net");
  const proxy = createServer((client) => {
    const target = connect(Number(new URL(server.url).port), "127.0.0.1");
    target.pipe(client);
    client.on("error", () => target.destroy());
    target.on("error", () => client.destroy());
    client.on("close", () => target.destroy());
    let left = bytes;
    client.on("data", (chunk: Buffer) => {
      target.write(chunk);
      left -= chunk.length;
      if (left > 0) return;
      client.pause();
      setTimeout(() => {
        left = bytes;
        client.resume();
      }, 20);
    });
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    proxy: proxy.close.bind(proxy) as Server["close"],
  };
}

test("a slow upload that moves can continue, until the total limit", async () => {
  const { url, proxy } = await slowProxy(512 * 1024);
  // 40 MiB at 512 KiB for each 20 ms: more than 1.6 seconds. The system keeps the last 10 MiB
  // of an upload in its memory, so the plugin sees no byte move for about 0.4 seconds.
  const files = maps(1, "x".repeat(40 * 1024 * 1024));
  const start = Date.now();
  expect(await send(files, { url }, { idle: 1200 })).toEqual({ sent: 1, known: 0 });
  expect(Date.now() - start).toBeGreaterThan(1200);

  server.stored.clear();
  await expect(send(files, { url }, { total: 700 })).rejects.toThrow("did not answer in time");
  proxy();
});
