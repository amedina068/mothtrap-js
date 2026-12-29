// The cases of the PII rules that the server and the SDKs share. filter-cases.json is a copy of
// tests/fixtures/scrub/filter-cases.json of the server. Each case goes through a real client, and the
// test reads the event that the client sends.
import { expect, test } from "vitest";
import cases from "../../core/test/filter-cases.json";
import type { RequestLike } from "../src/request";
import type { MothtrapEvent } from "../src/types";
import { makeClient, sentEvents } from "./helpers";

interface Case {
  name: string;
  place: string;
  input: any;
  expected: any;
  /** The switch "Hide email addresses" of a project. */
  hide_emails?: boolean;
  /** The template of the route. */
  route?: string;
}

/** The cases that do not apply to this SDK, with the reason. */
function reasonToSkip({ place, hide_emails }: Case): string | undefined {
  if (hide_emails) return "The switch is in the project. The SDK does not know it.";
  if (place === "frame_vars") return "The SDK sends no variables of a frame.";
  if (place === "logger") return "The SDK sends no logger.";
  return undefined;
}

/**
 * The cases where the SDK gives another result than the server, with the reason. The key is the place
 * and the name of the case. `result` makes the result of the SDK from the result of the server.
 */
const DIFFERENT: Record<string, { reason: string; result: (expected: any) => unknown }> = {
  "extra: a secret name at each depth": {
    reason: "PROTOCOL.md, section 9: the SDK sends a depth of 5.",
    result: () => ({ a: [{ b: { c: ["[Truncated]"] } }] }),
  },
  "extra: JSON text: a name that tells about a secret and holds none": {
    reason: "PROTOCOL.md, section 9: the SDK sends 1,024 characters of a text.",
    result: ({ a }) => ({ a: `${a.slice(0, 1021)}...` }),
  },
  "extra: the value of a very long secret name is a secret": {
    reason: "The SDK sends 256 characters of a name.",
    result: (expected) =>
      Object.fromEntries(
        Object.entries(expected).map(([key, value]) => [
          key.length > 256 ? `${key.slice(0, 253)}...` : key,
          value,
        ]),
      ),
  },
  "request.data: a text that is not JSON and not a form stays": {
    reason: "The text has a sensitive word, and no rule knows its form. See Rules.body.",
    result: () => "[Filtered]",
  },
};

// The SDK sends the query as an object, with the decoded values.
function queryOf(text: string): Record<string, string> | undefined {
  const query = Object.fromEntries(new URLSearchParams(text));
  return Object.keys(query).length ? query : undefined;
}

// The URL of an event has no query and no fragment. The query is in its own field.
function urlOf(text: string) {
  const [, url, query] = /^([^?#]*)(?:\?([^#]*))?/.exec(text)!;
  return { url, query: queryOf(query ?? "") };
}

const setAll = <T>(input: Record<string, T>, set: (key: string, value: T) => void) => {
  for (const [key, value] of Object.entries(input)) set(key, value);
};

const lower = (headers: object = {}) =>
  Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));

/** Sends the input of a case, and gives the output of the SDK and the output of the server. */
async function run({ place, input, expected, route }: Case): Promise<[unknown, unknown]> {
  const { client, sent } = makeClient({
    requestBody: "always",
    requestHeaders: place === "request.headers" ? Object.keys(input) : [],
    ...(place === "server_name" && { serverName: input }),
  });
  const send = () => client.captureMessage(place === "message" ? input : "x");
  const request = (fields: Partial<RequestLike>) =>
    client.captureRequest({ headers: {}, method: "GET", ...fields } as RequestLike, () => {
      if (route) client.setTransaction(`GET ${route}`);
      send();
    });
  const read = async () => (await sentEvents(client, sent))[0] as MothtrapEvent;
  switch (place) {
    case "context":
      client.setContext("app", input);
      send();
      return [(await read()).contexts?.app, expected];
    case "extra":
      setAll(input, (key, value) => client.setExtra(key, value));
      send();
      return [(await read()).extra, expected];
    case "tags":
      client.setTags(input);
      send();
      return [(await read()).tags, expected];
    case "breadcrumb":
      client.addBreadcrumb({ type: "http", data: input });
      send();
      return [(await read()).breadcrumbs?.[0]?.data, expected];
    case "breadcrumb.category":
      client.addBreadcrumb({ type: "http", category: input });
      send();
      return [(await read()).breadcrumbs?.[0]?.category, expected];
    case "user.data":
      client.setUser({ data: input });
      send();
      return [(await read()).user?.data, expected];
    case "message":
      send();
      return [(await read()).message?.formatted, expected];
    case "transaction":
      client.setTransaction(input);
      send();
      return [(await read()).transaction, expected];
    case "server_name":
      send();
      return [(await read()).server_name, expected];
    case "exception.type":
      client.captureException(Object.assign(new Error("x"), { name: input }));
      return [(await read()).exceptions?.[0]?.type, expected];
    case "request.data": {
      const type = typeof input === "string" ? "text/plain" : "application/json";
      request({ body: input, headers: { "content-type": type } });
      return [(await read()).request?.body, expected];
    }
    case "request.headers": {
      request({ headers: lower(input) as RequestLike["headers"] });
      return [lower((await read()).request?.headers), lower(expected)];
    }
    case "request.query":
      request({ url: `/?${input}` });
      return [(await read()).request?.query, queryOf(expected)];
    case "url": {
      const [, protocol = "https", host = "a.test", path] = /^(?:(\w+):\/\/([^/?#]*))?(.*)$/s.exec(
        input,
      )!;
      request({ url: path, protocol, headers: { host } });
      const { url, query } = (await read()).request!;
      return [
        { url: input.startsWith("/") ? url!.replace("https://a.test", "") : url, query },
        urlOf(expected),
      ];
    }
    default:
      throw new Error(`No place ${place}`);
  }
}

const all = (cases as Case[]).filter((item) => !reasonToSkip(item));

test.each(all.map((item) => [`${item.place}: ${item.name}`, item] as const))(
  "%s",
  async (name, item) => {
    const [actual, expected] = await run(item);
    const other = DIFFERENT[name];
    expect(actual).toEqual(other ? other.result(expected) : expected);
  },
);

test("the list has only cases that exist, and most cases apply to the SDK", () => {
  const names = all.map((item) => `${item.place}: ${item.name}`);
  expect(Object.keys(DIFFERENT).filter((name) => !names.includes(name))).toEqual([]);
  expect(cases.length).toBeGreaterThan(360);
  expect(all.length).toBeGreaterThan(320);
});
