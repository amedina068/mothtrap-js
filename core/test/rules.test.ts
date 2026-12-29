// The rules for the values of an event. The cases that the server and the SDKs share are in
// node/test/filter-cases.test.ts.
import { describe, expect, test } from "vitest";
import { hideSecrets } from "../src/secrets";
import { keyRule, normalize } from "../src/serialize";

const F = "[Filtered]";
const rules = keyRule().rules!;

// The server lets these secrets out. Each one can be in the event of a Node app.
describe("the rules that only the SDK has", () => {
  test.each([
    // The console writes a long value on the next line.
    ["{\n  password:\n   'hunter2 a',\n  n: 1 }", `{\n  password:\n   '${F}',\n  n: 1 }`],
    ["token: Bearer hunter2!Mark", `token: Bearer ${F}`],
    ['Invalid config: password="&hunter2=".', `Invalid config: password="${F}".`],
    ["userCVC=123 s3pass=x", `userCVC=${F} s3pass=${F}`],
    ["admin:hunter2@localhost", `${F}@localhost`],
    ["admin:hunter2@proxy:8080", `${F}@proxy:8080`],
    ["next=https%3A%2F%2Fa.test%3Ftoken%3Dhunter2", `next=${F}`],
  ])("%s", (text, expected) => expect(hideSecrets(text)).toBe(expected));

  test("the next line is not a value when it has no space at its start", () => {
    const text = 'invalid password:\n"password" length must be at least 8 characters';
    expect(hideSecrets(text)).toBe(text);
  });
  test("a code in the query of a URLSearchParams", () => {
    const value = { query: new URLSearchParams("code=abc&page=2"), code: "E1" };
    expect(normalize(value)).toEqual({ query: { code: F, page: "2" }, code: "E1" });
  });
  test("a secret in a name, and a second one", () => {
    const [one, two] = ["sk_live_abcdefghijkl1234", "sk_live_abcdefghijkl5678"];
    expect(normalize({ [one]: 1, [two]: 2 })).toEqual({ [F]: 1, [`${F} 2`]: 2 });
  });
  test("the name of a long key is read before its cut", () => {
    const key = `${"a_".repeat(200)}password`;
    expect(Object.values(normalize({ [key]: "hunter2" }) as object)).toEqual([F]);
  });
});

// A client of the app sends the URL and the body of a request.
test("the time is linear for a URL, a query, a body and an object", { timeout: 60_000 }, () => {
  const places: Record<string, (text: string) => unknown> = {
    path: (text) => rules.url(`https://a.test/${text}`, `GET /${text}`),
    route: (text) => rules.url(`https://a.test/${text}`, "GET /:a/:b/x/:token"),
    query: (text) => rules.url(`https://a.test/?${text}`),
    fragment: (text) => rules.url(`https://a.test/#${text}`),
    body: (text) => rules.body(text),
    json: (text) => rules.body(`{"a":${text}`),
    crumb: (text) => rules.crumb({ url: text, "http.query": text }),
    name: (text) => rules.deep({ [text]: text }),
  };
  const parts = ["a", "/", ":", "%", "%25", "%2F", "&", "=", "a=b&", "password=", "&token=a@", "#"];
  parts.push("@", "password=a#", ":token/", "{token}/", "<int:a>/", '{"a":', '"a":1,', "[", "[{");
  parts.push(
    '{"token":',
    '\\"a\\":',
    "\\",
    '"',
    "code=",
    "--password ",
    "--a",
    "<a>",
    "</a>",
    "</",
  );
  parts.push(
    "hooks.slack.com/services/a ",
    "api.telegram.org/bot1:a",
    "-----BEGIN PRIVATE KEY-----",
  );
  parts.push("eyJa.eyJa.", "eyJ.", "a:b@c.d ", "a%3Ab%40c.d ", "$2y$10$", "Basic YTpi", "+1 2");
  const time = (run: (text: string) => unknown, text: string): number => {
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 2; i++) {
      const start = performance.now();
      run(text);
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };
  const slow: unknown[] = [];
  for (const [place, run] of Object.entries(places))
    for (const part of parts) {
      const text = (size: number) => part.repeat(Math.ceil(size / part.length));
      // Linear is 8 times and quadratic is 64 times. A computer with other work gets more tries.
      const isSlow = () => {
        const large = time(run, text(64_000));
        return large > 40 && large > 20 * time(run, text(8_000)) + 20;
      };
      if ([1, 2, 3, 4].every(isSlow)) slow.push([place, part]);
    }
  expect(slow).toEqual([]);
});
