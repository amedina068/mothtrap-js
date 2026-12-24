// A key with a value in a text, for example in a log line, obeys the rules for the keys.
import { describe, expect, test } from "vitest";
import { consoleCrumb } from "../src/crumbs";
import { hideSecrets } from "../src/secrets";
import { keyRule, sendAll } from "../src/serialize";

const P = "hunter2!Mark";
const F = "[Filtered]";
const json = (value: unknown, times: number): string =>
  times ? json(JSON.stringify(value), times - 1) : String(value);

describe("a sensitive key in a text", () => {
  test.each([
    [
      `login failed {"email":"a","password":"${P}","n":1}`,
      `login failed {"email":"a","password":"${F}","n":1}`,
    ],
    [`{"password" : "${P}"}`, `{"password" : "${F}"}`],
    [`{"password":\n  "${P}"}`, `{"password":\n  "${F}"}`],
    [`{"pin":1234,"a":2}`, `{"pin":"${F}","a":2}`],
    [`{"access token":"${P}"}`, `{"access token":"${F}"}`],
    [`{"password":"a \\"quoted\\" ${P}\\\\","n":1}`, `{"password":"${F}","n":1}`],
    [`{"session":{"id":"${P}","l":["}"]},"n":1}`, `{"session":"${F}","n":1}`],
    [`{"tokens":["${P}","]"],"n":1}`, `{"tokens":"${F}","n":1}`],
    [`{ password: '${P}', n: 1 }`, `{ password: '${F}', n: 1 }`],
    [`{ 'x-api-key': '${P}' }`, `{ 'x-api-key': '${F}' }`],
    [`{\n  password:\n   '${P}',\n  n: 1 }`, `{\n  password:\n   '${F}',\n  n: 1 }`],
    [`{ password: ${P}, n: 1 }`, `{ password: ${F}, n: 1 }`],
    [`Map(1) { 'password' => '${P}' }`, `Map(1) { 'password' => '${F}' }`],
    [`password=${P}&x=1`, `password=${F}&x=1`],
    [`a=1&password=${P}`, `a=1&password=${F}`],
    [`password=${P} user=bob`, `password=${F} user=bob`],
    [`password=${P}, user=bob`, `password=${F}, user=bob`],
    [`password=a,b;c"d'e ok`, `password=${F} ok`],
    [`password = ${P} ok`, `password = ${F} ok`],
    [`password := "${P}" ok`, `password := "${F}" ok`],
    [`password: ${P} ok`, `password: ${F} ok`],
    [`Password: "${P} two words" ok`, `Password: "${F}" ok`],
    [`body: api_key=${P}`, `body: api_key=${F}`],
    [`X-Api-Key: ${P}`, `X-Api-Key: ${F}`],
    [`api key: ${P}`, `api key: ${F}`],
    [`card number: ${P}`, `card number: ${F}`],
    [`security code: 123.`, `security code: ${F}`],
    [`Cookie: session=${P}; b=${P}\nHost: a`, `Cookie: ${F}\nHost: a`],
    [`set-cookie: sid="${P} x"; Path=/`, `set-cookie: ${F}`],
    [`Authorization: Token ${P}`, `Authorization: ${F}`],
    [`Authorization: Digest username="bob", response="${P}"`, `Authorization: ${F}`],
    [`token: Bearer ${P}`, `token: ${F}`],
    [`Key (reset_token)=(${P}) already exists.`, `Key (reset_token)=${F}) already exists.`],
    [`/reset?token=${P}&code=${P}&a=1`, `/reset?token=${F}&code=${F}&a=1`],
    [`/a?user[token]=${P}&user%5Bpin%5D=1`, `/a?user[token]=${F}&user%5Bpin%5D=${F}`],
    [`failed\npassword: ${P}\nend`, `failed\npassword: ${F}\nend`],
    [`"password":"${P}`, `"password":"${F}`],
  ])("%s", (text, out) => {
    expect(hideSecrets(text)).toBe(out);
    // A second pass changes nothing.
    expect(hideSecrets(out)).toBe(out);
  });

  test.each([1, 2, 3, 4])("JSON in JSON, %i times", (times) => {
    const inner = { note: 'a "b" \\', password: `x"${P}\\`, list: [{ api_key: P }], keep: "me" };
    const text = json({ data: json(inner, 1) }, times);
    const out = hideSecrets(`failed ${text} end`);
    expect(out).not.toContain("Mark");
    expect(out).toMatch(/^failed .*keep.*me.* end$/);
    // The text is JSON as before.
    let value: unknown = out.slice(7, -4);
    for (let i = 0; i < times; i++) value = JSON.parse(value as string);
    expect(JSON.parse((value as { data: string }).data)).toEqual({
      ...inner,
      ...{ password: F, list: [{ api_key: F }] },
    });
  });

  test("a URL with escaped slashes", () => {
    const url = JSON.stringify({ u: `https://bob:${P}@h/x?access_token=${P}` });
    for (const text of [url, url.replaceAll("/", "\\/"), url.replaceAll("/", "\\\\/")])
      expect(hideSecrets(text)).not.toContain("Mark");
  });
});

test.each([
  "token=none token=null token: true, token=false token= x",
  '{"token":"","pin":null,"session":false,"password":"none"}',
  "password: \nnext line",
  "password= user=bob",
  "author: Ana, author_id=5 token_count=5 session_limit: 3 boarding_pass: A1",
  "country[code]=mx cache.key=a code=E1 key: 5",
  "TokenExpiredError: jwt expired",
  "AuthenticationError: bad credentials",
  "at login (/srv/auth/session.js:12:5) src/token.ts:7:1",
  "connect ECONNREFUSED http://auth-service:8080/health session-store:6379",
  "auth::login failed, if (token === undefined) token == null",
  "2026-12-24T10:20:30Z GET https://a.test/b?page=2 200 12ms",
  '{"level":"error","msg":"x: y","url":"/a/b","ms":12}',
  "password is wrong",
])("a usual text does not change: %s", (text) => {
  expect(hideSecrets(text)).toBe(text);
});

test("scrubAllow applies to a text too, but a known token stays filtered", () => {
  const rule = keyRule(["max_tokens", "token"]);
  const text =
    '{"max_tokens":5,"password":"x"} token=abc /a?token=def token: sk_live_abcdefghijkl1234';
  expect(hideSecrets(text, rule)).toBe(
    `{"max_tokens":5,"password":"${F}"} token=abc /a?token=def token: ${F}`,
  );
});

describe("the console", () => {
  const line = (...args: unknown[]) => consoleCrumb("error", args, keyRule()).message;
  test("a key and its value can be two arguments, or a format and its values", () => {
    expect(line("password:", P)).toBe(`password: ${F}`);
    expect(line("login failed", JSON.stringify({ password: P }))).toBe(
      `login failed {"password":"${F}"}`,
    );
    expect(line("password=%s user=%s", P, "bob", 5)).toBe(`password=${F} user=bob 5`);
    expect(line("100%, %s %d%%", "a")).toBe("100%, a %d%%");
    expect(line(new Error(`bad {"password":"${P}"}`))).toBe(`Error: bad {"password":"${F}"}`);
  });
  test("scrub: false keeps the text", () => {
    expect(consoleCrumb("error", [`password=${P}`], sendAll).message).toBe(`password=${P}`);
  });
  test("a secret at each place around the cut", () => {
    for (let before = 980; before < 1030; before++)
      expect(line(`${"x".repeat(before)} {"password":"${P}"}`)).not.toContain("hunt");
  });
});

test("a number that starts with 20 is a date, not a card", () => {
  for (let i = 0; i < 5000; i++) {
    const date = new Date(1766551234567 + i * 7919e3).toISOString();
    const text = date.replace(/[T]/, " ").replace(/[Z:.]/g, "");
    const digits = date.replace(/\D/g, "");
    expect(hideSecrets(`${text} ${digits}`)).toBe(`${text} ${digits}`);
  }
  expect(hideSecrets("4111 1111 1111 1111, 2221000000000009")).toBe(`${F}, ${F}`);
});

test("1 MB of a hostile text takes a linear time", () => {
  const parts = [
    "\\",
    '"',
    '\\"',
    '"a":',
    '"a":"',
    '\\"a\\":\\"',
    '"a" ',
    ":\\/\\/",
    "://a:",
    "?a=",
  ];
  const more = [
    '"password":"\\',
    '"password":',
    "password=",
    "password:\\",
    '"password":{',
    "cookie:",
  ];
  const last = [
    "a",
    " ",
    "a ",
    "a-",
    "a[",
    "a[a]",
    "token,",
    "token=a,",
    "&",
    "=",
    "'",
    "[",
    "x:",
    "4 ",
  ];
  const slow: string[] = [];
  for (const part of [...parts, ...more, ...last, 'password=a"', "password=\\", "auth:1", "a:\\"]) {
    const text = part.repeat(Math.ceil(1e6 / part.length));
    const start = performance.now();
    hideSecrets(text);
    if (performance.now() - start > 1500) slow.push(part);
  }
  expect(slow).toEqual([]);
}, 60_000);
