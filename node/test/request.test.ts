// The privacy rules of the request data, with no server.

import { keyRule, sendAll } from "@mothtrap/core";
import { describe, expect, test } from "vitest";
import { collectRequest, type RequestLike } from "../src/request";

const collect = (request: Partial<RequestLike>, options = {}) =>
  collectRequest(
    { headers: {}, ...request },
    { requestBody: "always", requestHeaders: [], rule: keyRule(), ...options },
  ).request;

describe("a body that is a text", () => {
  const body = (type: string, value: unknown, options = {}) =>
    collect({ headers: { "content-type": type }, body: value }, options).body;

  test("in JSON, a form and XML, only the secret goes away", () => {
    const F = "[Filtered]";
    for (const [type, value, expected] of [
      // The body is cut.
      [
        "application/json",
        '{"email":"a@example.com","password":"hunter2"',
        `{"email":"a@example.com","password":"${F}"`,
      ],
      ["application/json", '"password=hunter2"', `password=${F}`],
      ["text/plain", "user=a&access_token=hunter2", `user=a&access_token=${F}`],
      ["text/xml", "<Password>hunter2</Password>", `<Password>${F}</Password>`],
    ] as const) {
      expect(body(type, value), String(value)).toBe(expected);
    }
    for (let before = 1000; before < 1030; before++)
      expect(body("text/plain", `${"x".repeat(before)} secret=hunter2`)).not.toContain("hun");
  });

  test("another text with a sensitive word does not go out", () => {
    for (const [type, value] of [
      ["text/plain", "user,password\nbob,hunter2"],
      ["text/plain", "password=hun&ter2=&x=1"],
      ["text/plain", "user=a&access token=hunter2"],
      ["text/xml", '<input name="password" value="hunter2">'],
      ["application/json", Buffer.from("{'Api-Key': 'hunter2'}")],
      ["application/json", '{"id":1}\npassword hunter2'],
    ] as const) {
      expect(body(type, value), String(value)).toBe("[Filtered]");
    }
  });

  test("a form that is not a form", () => {
    const token = `ghp_${"a1B2".repeat(9)}`;
    for (const [value, expected] of [
      // curl -d has the type of a form for each body.
      ['{"password":"hunter2","id":1}', '{"password":"[Filtered]","id":1}'],
      ['{"a":"b=c","password":"hunter2"', '{"a":"b=c","password":"[Filtered]"'],
      [token, "[Filtered]"],
      [`${token}&x=1`, { "[Filtered]": "", x: "1" }],
      [`${token}=1`, { "[Filtered]": "1" }],
      ["a note", "a note"],
    ] as const) {
      expect(body("application/x-www-form-urlencoded", value), value).toEqual(expected);
    }
  });

  test("a token as the name of a parameter of the URL", () => {
    const token = `ghp_${"a1B2".repeat(9)}`;
    const request = collect({ url: `/p?${token}&${token}=1&x=1`, headers: {} });
    expect(JSON.stringify(request)).not.toContain("a1B2");
    expect(request.query).toMatchObject({ x: "1" });
  });

  test("a text that starts as a URL is not a form", () => {
    for (const url of [
      "postgres://admin:hunter2@db.internal/app?sslmode=require",
      "redis://:hunter2@cache:6379/0?timeout=5",
    ])
      expect(JSON.stringify(body("text/plain", url))).not.toContain("hunter2");
  });

  test("a private key in many texts hides the body", () => {
    const lines = [
      "-----BEGIN PRIVATE KEY-----",
      "MIIEowIBAAKCAQEA1234",
      "-----END PRIVATE KEY-----",
    ];
    expect(body("application/json", { lines })).toBe("[Filtered]");
  });

  test("another text goes out, cut to 1,024 characters", () => {
    expect(body("text/plain", "a note")).toBe("a note");
    expect(body("application/json", "{broken")).toBe("{broken");
    expect(body("text/plain", "x".repeat(5000))).toHaveLength(1024);
  });

  test("scrub: false sends the text as it is", () => {
    expect(body("text/plain", "password=hunter2", { rule: sendAll })).toBe("password=hunter2");
  });
});

describe("a header that holds a URL", () => {
  const headers = (values: Record<string, string>, options = {}) =>
    collect({ headers: values }, { requestHeaders: Object.keys(values), ...options }).headers;

  test("it has no query string, no fragment and no user info", () => {
    const url = "https://user:hunter2@shop.example.com/reset?token=hunter2#hunter2";
    for (const rule of [keyRule(), sendAll]) {
      expect(
        headers(
          {
            referer: url,
            location: "/reset?token=hunter2",
            origin: "https://user:hunter2@shop.example.com",
            "x-callback": url,
            "x-original-url": "/reset?token=hunter2",
            "content-location": "//user:hunter2@shop.example.com/a",
          },
          { rule },
        ),
      ).toEqual({
        Referer: "https://shop.example.com/reset",
        Location: "/reset",
        Origin: "https://shop.example.com",
        "X-Callback": "https://shop.example.com/reset",
        "X-Original-Url": "/reset",
        "Content-Location": "//shop.example.com/a",
      });
    }
  });

  test("a header of a proxy with a path has no query string", () => {
    for (const name of [
      "X-Original-URL",
      "X-Original-URI",
      "X-Rewrite-URL",
      "X-Forwarded-Uri",
      "X-Forwarded-Path",
      "X-Request-Uri",
      "X-Envoy-Original-Path",
      "X-Replaced-Path",
      "X-Url",
    ]) {
      const [value] = Object.values(headers({ [name]: "/reset?token=hunter2#hunter2" }) ?? {});
      expect(value, name).toBe("/reset");
    }
    // A header with other text does not change.
    expect(headers({ "X-Question": "is this ok? yes" })).toEqual({
      "X-Question": "is this ok? yes",
    });
  });

  test("the Referer of the default list has no token", () => {
    const { headers } = collect({ headers: { referer: "https://a.example.com/x?token=hunter2" } });
    expect(headers).toEqual({ Referer: "https://a.example.com/x" });
  });

  test("a key rule wins over the URL rule", () => {
    expect(headers({ "x-auth-url": "https://a.example.com/hunter2?x=1" })).toEqual({
      "X-Auth-Url": "[Filtered]",
    });
  });

  test("a header that is not a URL does not change", () => {
    const agent = "bot (+https://a.example.com/?q=1#x)";
    expect(headers({ "user-agent": agent, accept: "text/html;q=0.9" })).toEqual({
      "User-Agent": agent,
      Accept: "text/html;q=0.9",
    });
  });
});

describe("the value rules in a JSON body", () => {
  const token = "sk_live_abcdefghijkl1234";
  const pem = ["-----BEGIN RSA PRIVATE KEY-----", "MIIEow", "-----END RSA PRIVATE KEY-----"];
  const cases: [string, unknown][] = [
    ["a card number as a number", { note: 4242424242424242 }],
    ["a card number in a text", { note: "card 4242 4242 4242 4242" }],
    ["a token in a list", [{ note: [token] }]],
    ["a token as a key", { [token]: 1 }],
    ["a private key in many strings", { lines: pem }],
    ["a private key in one string", { note: pem.join("\n") }],
  ];
  const headers = { "content-type": "application/json" };
  test.each(cases)("%s is filtered, also when the body is a text", (_, body) => {
    const text = JSON.stringify(body);
    const sent = [body, text, Buffer.from(text)].map((value) => collect({ headers, body: value }));
    for (const { body: out } of sent) {
      expect(JSON.stringify(out)).toContain("[Filtered]");
      expect(JSON.stringify(out)).not.toMatch(/4242|sk_live|MIIE/);
      expect(out).toEqual(sent[0]!.body);
    }
    // The app turned the rules off.
    expect(collect({ headers, body: text }, { rule: sendAll }).body).toEqual(body);
  });
  test("a usual body does not change", () => {
    const body = { id: 1734567890123, note: "a", items: [{ sku: "X-1", total: 99.5 }] };
    expect(collect({ headers, body: JSON.stringify(body) }).body).toEqual(body);
  });
});
