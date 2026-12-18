import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { expect } from "vitest";
import { Client } from "../src/client";
import type { MothtrapEvent, Options } from "../src/types";

function findSchema(): string {
  let dir = process.cwd();
  for (let n = 0; n < 6; n++) {
    const file = join(dir, ".mothtrap-protocol/protocol/ingest-v1.schema.json");
    try {
      readFileSync(file);
      return file;
    } catch {
      dir = dirname(dir);
    }
  }
  throw new Error(
    ".mothtrap-protocol/protocol/ingest-v1.schema.json not found. Run scripts/fetch-protocol.sh.",
  );
}
const schemaFile = findSchema();
const schema = JSON.parse(readFileSync(schemaFile, "utf8"));
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validateBatch = ajv.compile(schema);

/** Fails the test when the batch does not match protocol/ingest-v1.schema.json. */
export function expectValidBatch(batch: unknown): void {
  const valid = validateBatch(batch);
  expect(validateBatch.errors ?? [], JSON.stringify(validateBatch.errors)).toEqual([]);
  expect(valid).toBe(true);
}

/** The test keys of the reference server. The legacy key has the old prefix. */
export const KEYS = {
  server: "mts_0123456789abcdef0123456789abcdef",
  browser: "mtp_fedcba9876543210fedcba9876543210",
  disabledBrowser: "mtp_dddddddddddddddddddddddddddddddd",
  legacyBrowser: "rbp_fedcba9876543210fedcba9876543210",
};

export interface Sent {
  url: string;
  init: RequestInit;
  batch: {
    sent_at: string;
    sdk: { name: string };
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
  const fn = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const gzip =
      (init.headers as Record<string, string> | undefined)?.["Content-Encoding"] === "gzip";
    const body =
      typeof init.body === "string"
        ? init.body
        : gzip
          ? await new Response(
              new Response(init.body).body!.pipeThrough(new DecompressionStream("gzip")),
            ).text()
          : await new Response(init.body).text();
    const batch = JSON.parse(body);
    expectValidBatch(batch);
    sent.push({ url: String(input), init, batch });
    const reply = replies.shift() ?? { status: 202 };
    if (reply instanceof Error) throw reply;
    const json = reply.body ?? {
      protocol: "1.0",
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

export function makeClient(options: Partial<Options> = {}, replies: Reply[] = []) {
  const fake = fakeFetch(replies);
  const client = new Client({
    url: "https://errors.example.com",
    key: KEYS.browser,
    fetch: fake.fetch,
    breadcrumbs: { console: false, fetch: false, xhr: false, navigation: false, clicks: false },
    globalHandlers: false,
    ...options,
  });
  return { client, sent: fake.sent };
}

/** Sends the queue and returns the events of all recorded batches. */
export async function sentEvents(client: Client, sent: Sent[]): Promise<MothtrapEvent[]> {
  await client.flush(1000);
  return sent.flatMap((request) => request.batch.items.map((item) => item.data));
}

export function thrown(message: string): Error {
  try {
    throw new Error(message);
  } catch (error) {
    return error as Error;
  }
}
