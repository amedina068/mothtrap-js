import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { expect } from "vitest";
import {
  CONTROL_HEADERS,
  createReferenceServer,
} from "../../.mothtrap-protocol/contract/server/server.mjs";
import { NodeClient } from "../src/client";
import type { MothtrapEvent, NodeOptions } from "../src/types";

export const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../..");

const schema = JSON.parse(
  readFileSync(join(repo, ".mothtrap-protocol/protocol/ingest-v1.schema.json"), "utf8"),
);
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validateBatch = ajv.compile(schema);

/** Fails the test when the batch does not match protocol/ingest-v1.schema.json. */
export function expectValidBatch(batch: unknown): void {
  validateBatch(batch);
  expect(validateBatch.errors ?? [], JSON.stringify(validateBatch.errors)).toEqual([]);
}

/** The test keys of the reference server. */
export const KEYS = {
  server: "mts_0123456789abcdef0123456789abcdef",
  disabledServer: "mts_dddddddddddddddddddddddddddddddd",
};

export interface Sent {
  url: string;
  headers: Record<string, string>;
  batch: {
    sent_at: string;
    sdk: { name: string; version: string; packages?: { name: string }[] };
    items: { type: string; id: string; data: MothtrapEvent }[];
  };
}

type Reply = { status: number; headers?: Record<string, string>; body?: unknown } | Error;

/**
 * A fetch that records each request and answers from a script. Each batch is
 * validated against the schema. The default answer is 202.
 */
export function fakeFetch(replies: Reply[] = []) {
  const sent: Sent[] = [];
  const fn = async (input: string | URL | Request, init: RequestInit = {}) => {
    const headers = init.headers as Record<string, string>;
    const raw =
      typeof init.body === "string" ? Buffer.from(init.body) : Buffer.from(init.body as Uint8Array);
    const text =
      headers["Content-Encoding"] === "gzip" ? gunzipSync(raw).toString() : raw.toString();
    const batch = JSON.parse(text);
    expectValidBatch(batch);
    sent.push({ url: String(input), headers, batch });
    const reply = replies.shift() ?? { status: 202 };
    if (reply instanceof Error) throw reply;
    const json = reply.body ?? {
      protocol: "1.2",
      accepted: batch.items.length,
      rejected: 0,
      items: batch.items.map((item: { id: string }) => ({ id: item.id, status: "accepted" })),
    };
    return new Response(JSON.stringify(json), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { fetch: fn as typeof fetch, sent };
}

/** A client with a fake fetch and no process handlers. */
export function makeClient(options: NodeOptions = {}, replies: Reply[] = []) {
  const fake = fakeFetch(replies);
  const client = new NodeClient({
    url: "https://errors.example.com",
    key: KEYS.server,
    fetch: fake.fetch,
    globalHandlers: false,
    ...options,
  });
  return { client, sent: fake.sent };
}

/** Sends the queue and returns the events of all recorded batches. */
export async function sentEvents(client: NodeClient, sent: Sent[]): Promise<MothtrapEvent[]> {
  await client.flush(2000);
  return sent.flatMap((request) => request.batch.items.map((item) => item.data));
}

export function thrown(message: string): Error {
  try {
    throw new Error(message);
  } catch (error) {
    return error as Error;
  }
}

/** A reference server for one test file, with its control API. */
export function referenceServer() {
  const server = createReferenceServer();
  let url = "";
  // The control API answers JSON of many shapes. The tests read it as any.
  const control = async (path: string, body?: unknown): Promise<any> =>
    (
      await fetch(`${url}/__control/${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: CONTROL_HEADERS,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    ).json();
  return {
    get url() {
      return url;
    },
    async start() {
      url = await server.listen();
    },
    stop: () => server.close(),
    control,
  };
}
