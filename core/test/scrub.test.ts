import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import { hideSecrets } from "../src/secrets";
import { keyRule, normalize, scrubbed } from "../src/serialize";

// The table of the rules for the keys. The server and the other SDKs have the same table.
const FILTERED = [
  ...["authorization", "Authorization", "Proxy-Authorization", "auth", "auth_token", "authToken"],
  ...["oauth_token", "access_code", "accessCode", "otp_code", "otpCode", "otp", "pin", "userPin"],
  ...["session", "session_id", "sessionId", "PHPSESSION", "password", "passwd", "db_pass"],
  ...["passphrase", "passcode", "security_code", "verification_code", "api_key", "apiKey"],
  ...["X-Api-Key", "access_key", "private_key", "client_secret", "token", "tokens", "csrf_token"],
  ...["cookie", "credentials", "credit_card", "card_number", "cvv", "cvc", "ssn", "signature"],
  // A usual word does not hide a secret in the same name.
  ...["author_token", "author_password", "author_api_key", "authorAuth", "token_count_secret"],
  ...["session_minutes_token", "boarding_pass_token", "author_pass"],
  ...["authenticated", "auth_author", "session_duration", "max_tokens"],
  ...[
    "DBPass",
    "DBPASS",
    "SMTPPass",
    "userOTPCode",
    "authorize_url",
    "authorizor",
    "authorizacion",
    "authorisation",
    "pin_code",
    "pass_code",
  ],
  ...["jwt", "bearer", "PHPSESSID", "sid", "connect.sid", "sig", "app_dsn", "credential"],
  ...["license_key", "recovery_code", "contrasena", "token_count_total"],
  "clave",
];
const SENT = [
  ...["author", "Author", "authors", "author_id", "authorId", "author-name", "post.author"],
  ...["authored_by", "authoring", "authority", "authorship"],
  ...[
    "token_count",
    "tokenCount",
    "session_token_count",
    "tokens_count",
    "session_minutes",
    "sessionMinutes",
  ],
  ...[
    "session_count",
    "token_limit",
    "session_lifetime",
    "sessionSeconds",
    "boarding_pass",
    "boardingPass",
    "boarding_passes",
  ],
  ...["country_code", "countryCode", "currency_code", "postal_code", "error_code", "status_code"],
  // In an object, these are usual names. In a URL they are not.
  ...["code", "key", "coupon[code]"],
  ...["zip_code", "country[code]", "currency.code", "errors[code]", "sort[key]", "cache.key"],
  ...["codes", "keys", "monkey", "sort_key", "cache_key", "compass", "footprint", "design"],
  ...["passenger", "pass_rate", "shipping", "note"],
];

describe("the rules for the keys", () => {
  const rule = keyRule();
  test.each(FILTERED)("%s is filtered", (key) => {
    expect(normalize({ [key]: "v" }, rule)).toEqual({ [key]: "[Filtered]" });
  });
  test.each(SENT)("%s is sent", (key) => {
    expect(normalize({ [key]: "v" }, rule)).toEqual({ [key]: "v" });
  });
});

test("in a URL, code is a login code and key is an API key", () => {
  const rule = keyRule();
  for (const key of ["code", "key", "coupon[code]", "api.key"]) expect(rule(key, true)).toBe(true);
  const usual = ["country", "currency", "postal", "zip", "error", "errors", "status", "exception"];
  for (const parent of usual) expect(rule(`${parent}[code]`, true)).toBe(false);
  for (const key of ["sort[key]", "cache.key", "zip_code"]) expect(rule(key, true)).toBe(false);
});

describe("scrubAllow", () => {
  test("scrubAllow is an exact name, with no upper case, - and _", () => {
    const rule = keyRule(["max_tokens", "Session-Name"]);
    expect(
      normalize(
        { maxTokens: 5, MAX_TOKENS: 6, session_name: "a", max_tokens_x: "a7", access_token: "8" },
        rule,
      ),
    ).toEqual({
      maxTokens: 5,
      MAX_TOKENS: 6,
      session_name: "a",
      max_tokens_x: "[Filtered]",
      access_token: "[Filtered]",
    });
  });

  test("a bad name in a list has no effect", () => {
    const bad = [undefined, null, "", "-", 5, {}, Object.create(null)] as unknown as string[];
    const value = { password: "a", note: "b" };
    const expected = { password: "[Filtered]", note: "b" };
    expect(normalize(value, keyRule(bad))).toEqual(expected);
    expect(normalize(value, keyRule("note" as never))).toEqual(expected);
  });

  const card = "4242 4242 4242 4242";
  test.each([
    ["a card number", card],
    ["a card number with hyphens", "4242-4242-4242-4242"],
    ["a Mothtrap key", `mts_${"0a".repeat(16)}`],
    ["a Stripe key", "sk_live_abcdefghijkl1234"],
    ["a GitHub token", `ghp_${"aB3".repeat(12)}`],
    ["a Slack token", "xoxb-1234567890-abcdef"],
    ["an AWS key", "AKIAIOSFODNN7EXAMPLE"],
    ["a JSON Web Token", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln"],
    ["a private key", "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----"],
    ["a private key with no end", `-----BEGIN PRIVATE KEY-----\nMIIEow${"IB".repeat(8)}`],
  ])("scrubAllow does not send %s", (_, value) => {
    const out = normalize(
      { session: value, nested: { token: { list: [value] } } },
      keyRule(["session", "token"]),
    );
    expect(out).toEqual({ session: "[Filtered]", nested: { token: { list: ["[Filtered]"] } } });
  });

  test("the password of a URL and the text around a secret", () => {
    const rule = keyRule(["session"]);
    const text = `see postgres://app:hunter2@db/app and ${card}, thanks`;
    const out = normalize({ session: text }, rule) as { session: string };
    expect(out.session).toBe("see postgres://app:[Filtered]@db/app and [Filtered], thanks");
  });

  test("a value with no sensitive key also has the rules for the values", () => {
    const value = { author: "Bearer abc123def456", note: card };
    const expected = { author: "Bearer [Filtered]", note: "[Filtered]" };
    expect(normalize(value)).toEqual(expected);
    expect(normalize(value, keyRule(["author"]))).toEqual(expected);
  });

  test("a usual value stays", () => {
    const values = ["2026-12-24", 1734567890123, 42, "Bearer authentication failed", "a@b.example"];
    expect(normalize({ session: values }, keyRule(["session"]))).toEqual({
      session: values,
    });
  });
});

describe("the secret parameter of a webhook URL", () => {
  const F = "[Filtered]";
  const workflow = "a.b.environment.api.powerplatform.com:443/workflows/1/triggers/manual/paths";

  // The cases of tests/fixtures/scrub/filter-cases.json of the server. The results are equal.
  test.each([
    [
      "a Teams workflow",
      `POST https://${workflow}/invoke?sv=1.0&sig=aB-c_1 (404), stop`,
      `POST https://${workflow}/invoke?sv=1.0&sig=${F} (404), stop`,
    ],
    [
      "Google Chat",
      "POST https://chat.googleapis.com/v1/spaces/AAAA/messages?key=K1&token=T-1%3D (404), stop",
      `POST https://chat.googleapis.com/v1/spaces/AAAA/messages?key=${F}&token=${F} (404), stop`,
    ],
    [
      "in JSON text with \\u0026",
      `{"url":"https://${workflow}/invoke?sv=1.0\\u0026sig=aB-c_1","n":1}`,
      `{"url":"https://${workflow}/invoke?sv=1.0\\u0026sig=${F}","n":1}`,
    ],
    [
      "in the query of another URL",
      "u=https%3A%2F%2Fchat.googleapis.com%2Fv1%3Fkey%3DK1%26token%3DT-1%253D&b=1",
      `u=https%3A%2F%2Fchat.googleapis.com%2Fv1%3Fkey%3D${F}%26token%3D${F}&b=1`,
    ],
  ])("%s", (_, text, expected) => {
    expect(hideSecrets(text)).toBe(expected);
    expect(hideSecrets(expected)).toBe(expected);
  });

  test("the other forms of the unit tests of the server", () => {
    const path = String.raw`{"u":"https:\/\/chat.googleapis.com\/v1\/spaces\/A\/messages?`;
    for (const [text, expected] of [
      [
        String.raw`${path}key\u003dK1\u0026token\u003dT1\u003d","b":1}`,
        String.raw`${path}key\u003d${F}\u0026token\u003d${F}","b":1}`,
      ],
      [
        "u=x.logic.azure.us%252Fw%253Fsv%253D1%2526sig%253DaB%25252Bc%2526b%253D1",
        `u=x.logic.azure.us%252Fw%253Fsv%253D1%2526sig%253D${F}%2526b%253D1`,
      ],
      ["https://chat.googleapis.com/v1/spaces/A/messages is down. See https://a.test/?sort=key"],
    ] as [string, string?][])
      expect(hideSecrets(text)).toBe(expected ?? text);
  });

  test("the secret does not go out in any form of the URL", () => {
    const sig = "AbC-dEf_123ghiJKL456mnoPQR789stuVWX0yzABC";
    const token = "tOkEnAbCdEf_123-ghiJKL456mnoPQR789stu";
    const query = "api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0";
    const chat = "https://chat.googleapis.com/v1/spaces/AAAAbCdEfGh/messages";
    for (const url of [
      `https://${workflow}/invoke?${query}&sig=${sig}`,
      `https://prod-12.westus.logic.azure.com:443/workflows/1/invoke?${query}&sig=${sig}`,
      `${chat}?key=${sig}&token=${token}%3D`,
    ])
      for (const form of [
        url,
        url.replaceAll("&", "\\u0026"),
        url.replaceAll("&", "&amp;"),
        url.replaceAll("/", "\\/"),
        encodeURIComponent(url),
        encodeURIComponent(encodeURIComponent(url)),
      ])
        for (const text of [
          `POST ${form} failed (400), stop`,
          `{"url":"${form}"}`,
          `Get "${form}": dial tcp`,
          `https://proxy.test/?u=${form}`,
        ]) {
          const out = hideSecrets(text);
          expect(out).not.toContain(sig);
          expect(out).not.toContain(token);
        }
  });
});

test("hideSecrets takes a linear time on a hostile text", () => {
  const samples = [
    "chat.googleapis.com",
    ".logic.azure.com?sig=",
    "chat.googleapis.com&key=%25",
    "eyJ",
    "eyJa.",
    "://a:",
    "Bearer ",
    "4-",
    "4 2",
    "-----BEGIN ",
    "sk_live_",
    "AKIA",
    "4111-",
    "4111 4111-",
  ];
  // The time of the processor, because other programs can make the test wait. It is about 500 ms on
  // a free machine. A search that is not linear needs more than 10 seconds.
  const started = process.cpuUsage();
  for (const sample of samples) hideSecrets(sample.repeat(100_000 / sample.length));
  const { user, system } = process.cpuUsage(started);
  expect((user + system) / 1000).toBeLessThan(5000);
});

test("a long text of 10 MB under an allowed key is cut first", () => {
  const started = performance.now();
  const out = normalize({ token: "Bearer ".repeat(1_500_000) }, keyRule(["token"])) as {
    token: string;
  };
  expect(out.token.length).toBeLessThanOrEqual(1024);
  expect(performance.now() - started).toBeLessThan(200);
});

test("a name of scrubAllow hides a secret at the cut, and in one value", () => {
  const rule = keyRule(["max_token"]);
  const url = "postgres://admin:hunter2xyz@db.internal/shop";
  for (let before = 990; before < 1024; before++) {
    const value = { max_token: `${"x".repeat(before)} ${url}` };
    expect(JSON.stringify(normalize(value, rule))).not.toContain("hunter2");
  }
  expect(scrubbed(rule, "max_token", 4096)).toBe(4096);
  expect(scrubbed(rule, "max_token", url)).not.toContain("hunter2");
  expect(scrubbed(rule, "max_token", url, true)).not.toContain("hunter2");
});

test("the digits of a UUID are not a card number", () => {
  const text = Array.from({ length: 100_000 }, () => `order ${randomUUID()} failed`).join("\n");
  expect(hideSecrets(text)).toBe(text);
  expect(hideSecrets(text.toUpperCase())).toBe(text.toUpperCase());
  const card = "4242-4242-4242-4242";
  expect(hideSecrets(`${randomUUID()} ${card}`)).toMatch(/^[\da-f-]{36} \[Filtered\]$/);
});

describe("an empty value at the end of a string in quotes", () => {
  const F = "[Filtered]";
  // The form of the quotes: usual, single, backtick, and JSON in JSON at two depths.
  const quotes = ['"', "'", "`", '\\"', '\\\\\\"'];
  test.each(quotes)("with the quote %s", (q) => {
    const texts = [
      [`GET failed url=${q}https://h.test/reset?token=${q} password=${q}#${q}`],
      [`call(url=${q}https://h.test/?token=${q}, secret=${q}#${q})`],
      [`{${q}url${q}:${q}https://h.test/?token=${q},${q}password${q}:${q}#${q}}`],
      [`[${q}https://h.test/?a=1&token=${q}, ${q}x${q}] password: ${q}#${q}`],
      [`msg=${q}no token: ${q} password=${q}#${q}`],
      [`url=${q}https://h.test/?token=${q} status=${q}500${q}`],
      [`url=${q}https://h.test/?token=${q}`],
      // The start of the text is cut.
      [`//h.test/?token=${q} password=${q}#${q}`],
      // An empty value in quotes, and a value that starts with a space.
      [`password=${q}${q} secret=${q}#${q} name=${q}ana${q}`],
      [`name=${q}ana${q} password=${q} #${q}`, `name=${q}ana${q} password=${q}#${q}`],
    ] as [string, string?][];
    for (const [text, expected = text] of texts)
      expect(hideSecrets(text.replace("#", "hunter2"))).toBe(expected.replace("#", F));
  });

  test("a text that is cut", () => {
    for (const [text, expected] of [
      ['Login failed: password=\\"hunter2"', `Login failed: password=\\"${F}"`],
      [
        'Order 512 failed, the API got "{\\"user\\":\\"ana\\",\\"password\\":\\"hunt',
        `Order 512 failed, the API got "{\\"user\\":\\"ana\\",\\"password\\":\\"${F}`,
      ],
      ['log=login password=\\"hunter2', `log=login password=\\"${F}`],
      [
        'got "{\\"url\\":\\"https://h.test/?token=" password="hunter2"',
        `got "{\\"url\\":\\"https://h.test/?token=" password="${F}"`,
      ],
    ] as const)
      expect(hideSecrets(text)).toBe(expected);
  });

  test("a secret that 0.7.0 removed never goes out", () => {
    // Backslashes, cuts and quotes that no program writes in this order.
    for (const text of [
      String.raw`{ q: 'C:\\dir\\', api_key: '&hunter2' }`,
      String.raw`path="C:\\" password=",hunter2"`,
      `<a title="it's" href='x'> token=" hunter2"`,
      String.raw`x-api-key: \"; url=\\\"/?api_key=" 'password' = ["hunter2"]}`,
      String.raw`secret=\", db.pwd:\'hunter2password=\"x\";`,
      `a=" password=" hunter2" b="c"`,
      // The secret has the form of a key, for example the end of a Base64 text.
      ...["&hunter2=", " hunter2=", ")hunter2:", "; hunter2=", "'hunter2="].flatMap((secret) => [
        `Invalid config: password="${secret}".`,
        `<input name="p" password="${secret}">`,
        `password="${secret}"!`,
        `password="${secret}"/x name="ana"`,
        `password="${secret}". Said "ok" and " no"`,
        `password="${secret}"|user=" bob"`,
      ]),
    ])
      expect(hideSecrets(text), text).not.toContain("hunter2");
    for (const next of [
      'status="500"',
      'userId="5" ok',
      'q=""',
      'body="it\'s x=1", n=2',
      'k="a">',
      'to="/x"',
    ])
      expect(hideSecrets(`url="/?token=" ${next}`)).toBe(`url="/?token=" ${next}`);
    expect(hideSecrets(`log="url='/?token=' id='5'"`)).toBe(`log="url='/?token=' id='5'"`);
  });

  // On a busy computer one measurement can be wrong. A quadratic time fails each time.
  test("the time is linear", { retry: 2, timeout: 60_000 }, () => {
    const samples = [
      'token=" ',
      'token="',
      "token=\\\" '",
      '"?token=" x=\'',
      "\"a 'b `c ",
      '\\"token=\\\\" ',
      '" token=',
    ];
    for (const sample of samples) {
      const time = (count: number) => {
        const text = sample.repeat(count / sample.length);
        let best = Number.POSITIVE_INFINITY;
        for (let n = 0; n < 5; n++) {
          const start = performance.now();
          hideSecrets(text);
          best = Math.min(best, performance.now() - start);
        }
        return best;
      };
      time(4000);
      // Linear is 16 times and quadratic is 256 times.
      expect(time(64_000), sample).toBeLessThan(128 * time(4000) + 20);
    }
  });
});
