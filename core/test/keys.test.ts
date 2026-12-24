// The table of keys that all the SDKs of Mothtrap share. keys.json is a copy of it.
import { describe, expect, test } from "vitest";
import { keyRule, normalize } from "../src/serialize";
import keys from "./keys.json";

const rule = keyRule();

describe("the table of keys", () => {
  test.each(keys.filtered)("%s is filtered", (key) => {
    expect(normalize({ [key]: "v" }, rule)).toEqual({ [key]: "[Filtered]" });
    expect(rule(key, true)).toBe(1);
  });
  test.each(keys.sent)("%s is sent", (key) => {
    expect(normalize({ [key]: "v" }, rule)).toEqual({ [key]: "v" });
    expect(rule(key, true)).not.toBe(1);
  });
  // The other SDKs filter these two names in an object too. JavaScript sends them: an
  // error of Node or of an API client has its cause in "code", and a list has its "key".
  test.each(["code", "key"])("%s is sent in an object and filtered in a URL", (key) => {
    expect(normalize({ [key]: "v" }, rule)).toEqual({ [key]: "v" });
    expect(rule(key, true)).toBe(1);
  });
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
          const chance = /passn|[a-z]ssn(es|id)$/i.test(key);
          if (rule(key) !== 1 && !USUAL.test(key) && !chance) leaks.push(key);
        }
  expect(count).toBeGreaterThan(5000);
  expect(leaks).toEqual([]);
});

test("a usual word does not send the secret word that follows it", () => {
  const usual = ["author", "authors", "authored", "authoring", "authority", "authorship"];
  const more = ["author_id", "token_count", "sessions_limit", "session_minutes", "tokenSeconds"];
  const short = ["pass", "pin", "otp", "sid", "sig", "ssn", "secret", "session", "clave"];
  const capital = (word: string) => `${word[0]!.toUpperCase()}${word.slice(1)}`;
  const leaks: string[] = [];
  // With no gap, authorsID is the id of the authors, not a sID.
  const glued = /^[a-z][A-Z]/;
  // With no gap, authorsdsname has no start of a part.
  const secrets = keys.filtered.filter((key) => key !== "dsname");
  for (const word of [...usual, ...more])
    for (const secret of [...secrets, ...short])
      for (const gap of ["", "_", "-", ".", " "])
        for (const next of [secret, capital(secret), secret.toUpperCase()])
          if (gap || !glued.test(next))
            if (rule(secret) === 1 && rule(next) === 1 && rule(word + gap + next) !== 1)
              leaks.push(word + gap + next);
  expect(leaks).toEqual([]);
  for (const word of [...usual, ...more]) expect(rule(word)).toBe(2);
});

test("a rare usual word does not send the secret word that follows it", () => {
  const usual = ["authentic", "authenticity", "possession", "possessions", "assessid"];
  const more = ["secretary", "secretaries", "secretaria", "secretario", "secretariats"];
  const leaks: string[] = [];
  // A "clave" is a secret only alone, and possessionsID is the id of the possessions.
  for (const word of [...usual, ...more])
    for (const secret of keys.filtered.filter((key) => !/^(clave|dsname|s_?i_?d)$/i.test(key)))
      for (const gap of ["", "_", "-", "."])
        if (rule(word + gap + secret) !== 1) leaks.push(word + gap + secret);
  expect(leaks).toEqual([]);
  for (const word of [...usual, ...more]) expect(rule(word)).toBe(2);
  expect(rule("possessionsid")).toBe(1);
});
