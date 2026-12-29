// The table of keys that all the SDKs of Mothtrap share. keys.json is a copy of it.
import { describe, expect, test } from "vitest";
import { browserRule, keyRule, normalize } from "../src/serialize";
import keys from "./keys.json";

const rule = keyRule();

describe("the table of keys", () => {
  // The server sends the first name, because an app is an authenticator, and filters the others.
  const usual = "authenticator";
  const strict = ["boardSn", "dsName"];
  test.each(keys.filtered.filter((key) => key !== usual))("%s is filtered", (key) => {
    expect(normalize({ [key]: "v" }, rule)).toEqual({ [key]: "[Filtered]" });
    expect(rule(key, true)).toBe(true);
  });
  test.each([...keys.sent.filter((key) => !strict.includes(key)), usual])("%s is sent", (key) => {
    expect(normalize({ [key]: "v" }, rule)).toEqual({ [key]: "v" });
  });
  // The other SDKs filter these two names in an object too. JavaScript sends them: an
  // error of Node or of an API client has its cause in "code", and a list has its "key".
  test.each(["code", "key"])("%s is sent in an object and filtered in a URL", (key) => {
    expect(normalize({ [key]: "v" }, rule)).toEqual({ [key]: "v" });
    expect(rule(key, true)).toBe(true);
  });
});

test("the rule of the browser filters each sensitive name, and some usual ones", () => {
  const small = browserRule();
  expect(keys.filtered.filter((key) => !small(key))).toEqual([]);
  // The browser build has no space for these words.
  const more = /authentic|possession|secretar|assess/i;
  expect(keys.sent.filter((key) => small(key) && !more.test(key))).toEqual([]);
  expect([small("code"), small("key"), small("code", true), small("key", true)]).toEqual([
    false,
    false,
    true,
    true,
  ]);
  expect(browserRule(["Session-Name"])("session_name")).toBe(false);
});

// The rule of version 0.6.0.
const OLD =
  /pass_?(w(or)?d|phrase)|pwd|secret|token|(api|access|private|encryption)_?key|auth|credentials|cookie|session|csrf|xsrf|credit_?card|c(ard|c)_?number|cvv|cvc|ssn|signature|(^|[^a-z])(pass|pin|otp)$/;
const before = (key: string) =>
  OLD.test(
    key
      .replace(/([a-z])([A-Z])/g, "$1_$2")
      .replace(/[- ]/g, "_")
      .toLowerCase(),
  );
const USUAL =
  /author(?!i[sz])|(token|session)s?[_-]?(count|limit|lifetime|minutes|seconds)$|boarding[_-]?pass$/i;

test("no key that 0.6.0 filtered goes out now, except the usual words", () => {
  const words = [
    ...[
      "password",
      "passwd",
      "pwd",
      "pass",
      "passphrase",
      "secret",
      "token",
      "apiKey",
      "accessKey",
    ],
    ...["privateKey", "encryptionKey", "auth", "oauth", "credentials", "cookie", "session", "csrf"],
    ...["creditCard", "cardNumber", "ccNumber", "cvv", "cvc", "ssn", "signature", "pin", "otp"],
    ...["tokenCount", "authorId", "authorization", "boardingPass"],
  ];
  const capital = (word: string) => `${word[0]!.toUpperCase()}${word.slice(1)}`;
  const forms = [
    ...[(word: string) => word, capital, (word: string) => word.toUpperCase()],
    (word: string) => word.replace(/[A-Z]/g, "_$&").toLowerCase(),
    (word: string) => word.replace(/[A-Z]/g, "-$&").toLowerCase(),
  ];
  const starts = ["", "user", "user_", "my-", "DB", "x", "s3", "OLD_"];
  const ends = ["", "s", "es", "S", "2", "_id", "Id", "ID", "No", "Number", "Value", "_hash", "-x"];
  let count = 0;
  const leaks: string[] = [];
  for (const word of words)
    for (const form of forms)
      for (const start of starts)
        for (const end of ends) {
          const key = start + form(word) + end;
          if (!before(key)) continue;
          count++;
          // In PASSNumber, 0.6.0 found "ssn". It sent passNumber. In a name with no gap,
          // a vowel after "ssn" is a usual word, for example classnames.
          const chance = /passn|[a-z\d]ssnes$/i.test(key);
          // The rules of the server want a gap before these words, or no word after them. The
          // digits of a card are filtered in each text.
          const server = /cc[-_]?number|cv[cv]./i.test(key);
          if (!rule(key) && !USUAL.test(key) && !chance && !server) leaks.push(key);
        }
  expect(count).toBeGreaterThan(5000);
  expect(leaks).toEqual([]);
});

test("a usual word does not send the secret word that follows it", () => {
  const usual = ["author", "authors", "authored", "authoring", "authority", "authorship"];
  const more = ["author_id", "token_count", "sessions_limit", "session_minutes", "tokenSeconds"];
  const short = ["pass", "pin", "otp", "sid", "sig", "ssn", "secret", "session"];
  const capital = (word: string) => `${word[0]!.toUpperCase()}${word.slice(1)}`;
  const leaks: string[] = [];
  // A "clave" is a secret only alone.
  const secrets = keys.filtered.filter((key) => !/^(dsname|clave)$/i.test(key));
  for (const word of [...usual, ...more])
    for (const secret of [...secrets, ...short])
      for (const gap of ["_", "-", ".", " "])
        for (const next of [secret, capital(secret), secret.toUpperCase()])
          if (rule(secret) && rule(next) && !rule(word + gap + next)) leaks.push(word + gap + next);
  expect(leaks).toEqual([]);
  for (const word of [...usual, ...more]) expect(rule(word)).toBe(false);
});

test("a rare usual word does not send the secret word that follows it", () => {
  const usual = ["authentic", "authenticity", "possession", "possessions", "assessid"];
  const more = ["secretary", "secretaries", "secretaria", "secretario", "secretariats"];
  const leaks: string[] = [];
  // A "clave" is a secret only alone, and possessionsID is the id of the possessions.
  for (const word of [...usual, ...more])
    for (const secret of keys.filtered.filter((key) => !/^(clave|dsname|s_?i_?d)$/i.test(key)))
      for (const gap of ["_", "-", "."])
        if (!rule(word + gap + secret)) leaks.push(word + gap + secret);
  expect(leaks).toEqual([]);
  for (const word of [...usual, ...more]) expect(rule(word)).toBe(false);
  expect(rule("possessionsid")).toBe(true);
});
