// What the rules of @mothtrap/node never send. The values of 0.9.1 and of the server are together
// here: a change of the rules must not open a place that a version before it closed.

import { afterEach, describe, expect, test, vi } from "vitest";
import { Rules } from "../../core/src/scrub/rules";
import { withBudget } from "../../core/src/scrub/work";
import type { NodeClient } from "../src/client";
import type { MothtrapEvent, NodeOptions } from "../src/types";
import { makeClient } from "./helpers";
import KNOWN from "./known-leaks.json";
import { CHILDREN, KEYS, leaks, PARENTS } from "./secrets";

afterEach(() => vi.restoreAllMocks());

const OPTIONS = {
  breadcrumbs: false,
  contextLines: 0,
  requestBody: "always",
  requestHeaders: ["x-custom"],
  sendErrorProperties: true,
} satisfies NodeOptions;

/** The events of the calls, in their order. */
async function send(run: (client: NodeClient) => void): Promise<MothtrapEvent[]> {
  const { client, sent } = makeClient(OPTIONS);
  run(client);
  await client.flush(5000);
  return sent.flatMap(({ batch }) => batch.items.map((item) => item.data));
}

const capture = async (context: object, error = new Error("x")): Promise<MothtrapEvent> => {
  const [event] = await send((client) => client.captureException(error, context));
  return event!;
};
const post = async (type: string, body: unknown): Promise<MothtrapEvent> => {
  const headers = { host: "h", "content-type": type };
  const [event] = await send((client) =>
    client.withRequest({ method: "POST", url: "/orders?page=2", headers, body }, () => {
      client.setUser({ id: 7 });
      client.captureException(new Error("the cause"), { extra: { note: "mine" } });
    }),
  );
  return event!;
};

// known-leaks.json has the values that 0.9.1 also sent, with the places. The server filters a part of
// them. If a change closes one more place, remove it from the file. Never add a place.
test("a secret in each place of an event", async () => {
  const found = await leaks(async (run) => (await send(run)).map((data) => JSON.stringify(data)));
  expect(found).toEqual(KNOWN);
}, 120_000);

test("the value of each sensitive key", async () => {
  const value = (index: number) => `Zq7Rk2Lm9Xp4Vt8Bn3Hs${String(index).padStart(4, "0")}`;
  const out = (json: string, names: string[]) =>
    names.filter((_, index) => json.includes(value(index)));
  const headers = { host: "h", "content-type": "application/x-www-form-urlencoded" };
  for (let start = 0; start < KEYS.length; start += 40) {
    const names = KEYS.slice(start, start + 40);
    const data = Object.fromEntries(names.map((name, index) => [name, value(index)]));
    const query = String(new URLSearchParams(data));
    const events = await send((client) => {
      client.captureException(new Error("x"), {
        extra: data,
        contexts: { job: data },
        tags: data,
      });
      client.withScope(() => {
        client.addBreadcrumb({ data });
        client.captureException(Object.assign(new Error("x"), data));
      });
      for (const body of [{ items: [data] }, data, query])
        client.withRequest({ method: "POST", url: `/p?${query}`, headers, body }, () =>
          client.captureException(new Error("x")),
        );
    });
    expect(events).toHaveLength(5);
    for (const event of events) expect(out(JSON.stringify(event), names)).toEqual([]);
  }
  const fields = Object.fromEntries(CHILDREN.map((name, index) => [name, value(index)]));
  for (const parent of PARENTS) {
    const event = await capture({ extra: { [parent]: fields } });
    expect(out(JSON.stringify(event), CHILDREN), parent).toEqual([]);
  }
});

test.each([
  // The end of a cut text can have a part of a secret, also when the text before it shrinks.
  ["extra", 1536],
  ["context", 1536],
  ["text body", 1536],
  ["error", 16_384],
  ["message", 16_384],
  ["param", 16_384],
  ["user", 16_384],
])("%s: a secret at the cut", async (place, cut) => {
  const token = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
  const line = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0NTY3ODkw";
  const pem = (count: number) =>
    `-----BEGIN PRIVATE KEY-----\n${line.repeat(count)}\n-----END PRIVATE KEY-----\n`;
  const head = pem(Math.floor((cut * 0.8) / line.length));
  for (const [secret, part] of [
    [`ghp_${token}`, "a1B2c3D4"],
    ["4111 1111 1111 1111", "4111 1111"],
    ["postgres://u:S3cretPassw0rd@db/x", "S3cret"],
  ] as const) {
    for (const keep of [12, 18, 24, 27]) {
      const text = `${head}${".".repeat(cut - head.length - keep - 1)} ${secret} tail`;
      const event =
        place === "text body"
          ? await post("text/plain", text)
          : (
              await send((client) => {
                if (place === "message") client.captureMessage(text);
                else if (place === "error") client.captureException(new Error(text));
                else if (place === "param")
                  client.captureMessage("x {v}", "info", { params: { v: text } });
                else if (place === "user") {
                  client.setUser({ id: text });
                  client.captureMessage("x");
                } else
                  client.captureMessage("x", "info", {
                    [place === "extra" ? "extra" : "contexts"]: { job: { log: text } },
                  });
              })
            )[0];
      expect(JSON.stringify(event), `${secret} ${keep}`).not.toContain(part);
    }
  }
});

describe("a fault or a hostile value never costs the event", () => {
  test("a rule that throws", async () => {
    for (const rule of ["isSecretPair", "textRule"] as const)
      vi.spyOn(Rules.prototype, rule).mockImplementation(() => {
        throw new RangeError("the rule failed");
      });
    const extra = { note: "a password=hunter2", id: 7, name: "ana" };
    const { extra: sent } = await capture({ extra });
    expect(sent).toEqual({ note: "[Filtered]", id: 7, name: "ana" });
    const [event] = await send((client) =>
      client.withRequest(
        {
          method: "POST",
          url: "/p?password=hunter2",
          headers: { host: "h", "x-custom": "password=hunter2", "content-type": "text/plain" },
          body: "a=1&password=hunter2",
        },
        () => {
          client.setUser({ id: 7, username: "password=hunter2" });
          client.addBreadcrumb({ message: "password=hunter2" });
          client.captureException(new Error("password=hunter2"), {
            tags: { note: "password=hunter2", plan: "pro" },
            contexts: { job: { note: "password=hunter2" } },
          });
        },
      ),
    );
    expect(event).toMatchObject({
      exceptions: [{ message: "[Filtered]" }],
      tags: { note: "[Filtered]", plan: "pro" },
      user: { id: "7" },
      contexts: { job: { note: "[Filtered]" } },
    });
    expect(JSON.stringify(event)).not.toContain("hunter2");
  });

  test("a body with 100,000 levels", async () => {
    for (const type of ["application/json", "text/plain", "application/x-www-form-urlencoded"])
      for (const open of ["[", '{"a":', '[{"password":'])
        for (const count of [200, 2000, 100_000]) {
          const event = await post(type, `${open.repeat(count)}"hunter2"`);
          expect(event.exceptions?.[0]?.message, `${type} ${open} ${count}`).toBe("the cause");
          expect(event.extra).toEqual({ note: "mine" });
          if (open.includes("password")) expect(JSON.stringify(event)).not.toContain("hunter2");
        }
    const closed = `${"[".repeat(2000)}"password=hunter2"${"]".repeat(2000)}`;
    const event = await capture({ extra: { closed, id: 7 } });
    expect(event.extra?.id).toBe(7);
    expect(JSON.stringify(event)).not.toContain("hunter2");
  });
});

describe("the limit of the work for one event", () => {
  const line = '{"level":"info","url":"https://api.example.com/v1/users?id=12345","ms":12}\n';

  test("100 log strings go out in full", async () => {
    const rows = Array.from({ length: 100 }, () => line.repeat(40));
    const { extra } = await capture({ extra: { rows } });
    expect(JSON.stringify(extra)).not.toContain("[Truncated]");
  });

  test("after the limit, a text that no rule read never goes out", async () => {
    const rows = Object.fromEntries(
      Array.from({ length: 190 }, (_, i) => [`row${i}`, `${"--password x ".repeat(110)}${i}`]),
    );
    const job = { password: 123456789, note: "password=hunter2", id: 5 };
    const event = await capture({ contexts: { big: { a: rows, b: rows } }, extra: { job } });
    expect(event.extra).toEqual({ job: "[Truncated]" });
    expect(event.exceptions?.[0]?.message).toBe("x");
    expect(JSON.stringify(event)).not.toContain("hunter2");
    // The next event has its own limit.
    const next = await capture({ extra: { job } });
    expect(next.extra).toEqual({ job: { password: F, note: `password=${F}`, id: 5 } });
  });

  test("a client of the app cannot use the limit of the event", async () => {
    const body = Array.from({ length: 200 }, () => "--password x ".repeat(200));
    const event = await post("application/json", { body });
    expect(event).toMatchObject({
      user: { id: "7" },
      extra: { note: "mine" },
      request: { url: "http://h/orders", query: { page: "2" } },
    });
  });

  test("a hostile event takes a short time", async () => {
    const rows = (text: string) => ({
      rows: Array.from({ length: 100 }, () => text.repeat(9000 / text.length)),
    });
    const keys = Object.fromEntries(
      Array.from({ length: 5000 }, (_, i) => [`${"password=".repeat(900)}${i}`, "x"]),
    );
    for (const extra of [rows("--password "), rows('{"a":'), rows("@:"), rows("a=%25&"), keys]) {
      const { client } = makeClient(OPTIONS);
      const before = process.cpuUsage();
      client.captureException(new Error("x"), { extra });
      const { user } = process.cpuUsage(before);
      // About 50 ms on a quiet computer, and more than 4 s with no limit.
      expect(user / 1000).toBeLessThan(1000);
      await client.flush(1000);
    }
  });

  test("a limit in a limit is a part of it", () => {
    const rules = new Rules([]);
    const text = "an order 5";
    const read = () => rules.text(text);
    withBudget(25, () => {
      expect(withBudget(5, () => [read(), read()])).toEqual([text, "[Truncated]"]);
      expect([read(), read(), read()]).toEqual([text, text, "[Truncated]"]);
    });
    expect(read()).toBe(text);
  });
});

const F = "[Filtered]";
