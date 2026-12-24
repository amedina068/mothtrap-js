// The privacy rules of the request data, with no server.

import { keyRule, sendAll } from "@mothtrap/core";
import { describe, expect, test } from "vitest";
import { collectRequest, type RequestLike } from "../src/request";

const collect = (request: Partial<RequestLike>, options = {}) =>
  collectRequest(
    { headers: {}, ...request },
    { requestBody: "always", requestHeaders: [], sendUserIp: false, rule: keyRule(), ...options },
  ).request;

describe("a body that is a text", () => {
  const body = (type: string, value: unknown, options = {}) =>
    collect({ headers: { "content-type": type }, body: value }, options).body;

  test("a sensitive word hides the whole text", () => {
    for (const [type, value] of [
      ["application/json", '{"email":"a@example.com","password":"hunter2"'],
      ["application/json", Buffer.from("{'Api-Key': 'hunter2'}")],
      ["application/json", '"password=hunter2"'],
      ["text/plain", "user=a&access token=hunter2"],
      ["text/plain", `${"x".repeat(5000)} secret=hunter2`],
      ["text/xml", "<Password>hunter2</Password>"],
    ] as const) {
      expect(body(type, value), String(value)).toBe("[Filtered]");
    }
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
