// Half of an emoji is not a valid character. A server refuses the whole batch for one of them.
import { expect, test } from "vitest";
import { makeClient, sentEvents } from "./helpers";

const HIGH = "\ud83d";
const LOW = "\ude00";

test("half of a character becomes U+FFFD in each text and in each key", async () => {
  const { client, sent } = makeClient({
    beforeSend: (event) => ({ ...event, transaction: `hook ${HIGH}` }),
  });
  client.setTag(`tag${HIGH}`, `value${LOW}`);
  client.setUser({ id: `id${HIGH}x` });
  client.addBreadcrumb({ message: `crumb${HIGH}`, data: { [`key${LOW}`]: `${HIGH}${HIGH}` } });
  client.captureException(new Error(`name ${HIGH}`), { extra: { ok: "😀", text: "\\ud83d \\" } });
  const [event] = await sentEvents(client, sent);
  expect(event).toMatchObject({
    transaction: "hook \ufffd",
    exceptions: [{ message: "name \ufffd" }],
    tags: { "tag\ufffd": "value\ufffd" },
    user: { id: "id\ufffdx" },
    breadcrumbs: [{ message: "crumb\ufffd", data: { "key\ufffd": "\ufffd\ufffd" } }],
    extra: { ok: "😀", text: "\\ud83d \\" },
  });
});

test("a cut does not divide a character", async () => {
  const { client, sent } = makeClient({ contextLines: 0 });
  // With 0 to 3 letters before them, a cut falls in the middle of an emoji.
  for (const start of ["", "a", "ab", "abc"]) {
    const text = start + "😀".repeat(9000);
    client.captureException(new Error(text), { extra: { text, [text]: 1 }, tags: { text } });
  }
  const events = await sentEvents(client, sent);
  expect(events).toHaveLength(4);
  const json = JSON.stringify(events);
  expect(json).not.toMatch(/\ufffd|\\ud/);
  for (const event of events) {
    expect(event.exceptions![0]!.message!.length).toBeGreaterThanOrEqual(8191);
    expect((event.extra!.text as string).length).toBeGreaterThanOrEqual(1023);
  }
});
