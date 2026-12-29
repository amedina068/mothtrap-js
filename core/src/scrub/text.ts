// The rules for the value of a text: the known forms of a token, a private key and the password of a
// URL. Some rules read the text by hand, because a pattern for them costs quadratic time.

import { cards, PHONE_DIGITS } from "./cards";
import { keyValues, options, tags } from "./fields";
import { isPhoneId } from "./keys";
import { encodedUrlLogins, hostLogins, urlLogins } from "./logins";
import type { Rules } from "./rules";
import { webhooks } from "./webhooks";
import { Edits, FILTERED, oneOf, Source } from "./work";

// The password in the user info of a URL. In JSON text, each "/" can have backslashes before it.
const USER_INFO = /(:\\*\/\\*\/[^\s/:@]*):[^\s/@]+@/g;
// The tokens with a known start.
const TOKENS =
  /\b(?:(?:mt|rb)[sp]_[\da-f]{32}\b|(?:AKIA|ASIA)[A-Z\d]{16}\b|(?:sk|rk)_(?:live|test)_[A-Za-z\d]{10,}|whsec_[A-Za-z\d+/=]{16,}|gh[pousr]_[A-Za-z\d]{36,}|github_pat_\w{22,}|glpat-[\w-]{20,}|xox[abeoprs]-[A-Za-z\d-]{10,}|xapp-\d-[A-Za-z\d-]{10,}|sk-(?:(?:proj|ant|svcacct|admin)-[\w-]{20,}|[A-Za-z\d]{32,})|AIza[\w-]{35}|base64:(?:[A-Za-z\d+/]{43}=|[A-Za-z\d+/]{22}==)|\d{8,12}:AA[\w-]{33})/g;
// The forms of 0.9.1. They find a token that is cut, and a token with an unknown second part, for example
// sk-or-v1- and a web token with an encrypted payload.
const MORE_TOKENS =
  /\b(?:(?:(?:mt|rb)[sp]|[sr]k_(?:live|test)|whsec|gh[pousr]|github_pat)_|xox[a-z]-|sk-|AIza|eyJ)[\w.+/=-]{16,}|\bA[KS]IA[A-Z\d]{16}/g;
const TOKEN_HINT =
  /eyJ|[sp]_|A[KS]IA|k_live_|k_test_|whsec_|gh[our]_|github_pat_|glpat-|xox|xapp-|sk-|AIza|base64:|:AA/;
// A JSON Web Token is two base64url parts that start with "eyJ", and a signature.
const JWT_RUN = /[\w.-]{8,}/g;
const BEARER = /\b(bearer)\s+([\w.~+/=|-]{8,})/gi;
const BASIC = /\b(basic\s+)([a-z\d+/]{2,}={0,2})/gi;
const MORE_BASIC = /\b([Bb]asic\s+)(?=[\w+/-]*(?:\d|[+/=]|[a-z][A-Z]))[\w+/-]{8,}=*/g;
// The hash of a password: bcrypt and Argon2.
const HASH = /\$2[abxy]?\$\d{2}\$[./A-Za-z\d]{22,}|\$argon2(?:id|i|d)\$[A-Za-z\d=,$./+]+/g;
const PEM_BEGIN = /-----BEGIN [A-Z\d ]{0,80}PRIVATE KEY(?: BLOCK)?-----/g;
const PEM_LINE = /-----(?:END [A-Z\d ]{0,80}PRIVATE KEY(?: BLOCK)?-----|BEGIN )/g;
// The text between the first line of a key and its body, for example in util.inspect or in a log.
const PEM_GAP = /^(?:[\s:;,"'`+>|*#]|\\+[nr])*/;
// The lines of an encrypted key and of a PGP key, for example "DEK-Info: AES-256-CBC,0A1B".
const PEM_HEADER = /^(?:proc-type|dek-info|version|comment|hash|charset|messageid):/i;
const PEM_ROW = /[A-Za-z\d+/=]{16,}/g;
const isBase64 = /* @__PURE__ */ oneOf(
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=",
);
const ENCODED_AT = /%(?:25)?40/;

/** Applies the rules to free text. `parent` is the key that has the text. */
export function values(text: string, parent: string, rules: Rules): string {
  let out = webhooks(text);
  const hasAddress = text.includes("@") && text.includes(":");
  const hasEncoded = ENCODED_AT.test(out);
  if (hasAddress) out = urlLogins(out);
  if (hasEncoded) out = encodedUrlLogins(out);
  if (hasAddress) out = out.replace(USER_INFO, `$1:${FILTERED}@`);
  if (out.includes("eyJ")) out = out.replace(JWT_RUN, webTokens);
  if (TOKEN_HINT.test(out)) out = out.replace(TOKENS, FILTERED).replace(MORE_TOKENS, FILTERED);
  out = out.replace(BEARER, (whole, word: string, token: string) =>
    /[\d._~+/=|-]/.test(token) ? `${word} ${FILTERED}` : whole,
  );
  if (out.includes("$")) out = out.replace(HASH, FILTERED);
  if (out.includes("PRIVATE KEY")) out = privateKeys(out);
  if (/[:=]/.test(out)) out = keyValues(out, parent, 0, rules);
  if (out.includes("</")) out = tags(out, rules);
  out = out.replace(BASIC, (whole, word: string, code: string) =>
    isLogin(code) ? word + FILTERED : whole,
  );
  out = out.replace(MORE_BASIC, `$1${FILTERED}`);
  if (out.includes("--")) out = options(out, rules);
  if (hasAddress) out = hostLogins(out, false);
  if (hasEncoded) out = hostLogins(out, true);
  return rules.isId
    ? out
    : cards(out, out.length >= PHONE_DIGITS && isPhoneId(parent), rules.ofUser);
}

// Filters each web token in a run of the characters of a token.
function webTokens(run: string): string {
  if (!run.includes("eyJ")) return run;
  const parts = run.split(".");
  const out: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    const start = part.search(/\beyJ[\w-]/);
    if (start < 0 || index + 2 >= parts.length || !/^eyJ[\w-]/.test(parts[index + 1]!)) {
      out.push(part);
      continue;
    }
    out.push(part.slice(0, start) + FILTERED);
    index += 2;
  }
  return out.join(".");
}

// True for the base64 form of user:password.
function isLogin(code: string): boolean {
  const user = attemptDecode(code.replace(/=+$/, ""));
  return user?.includes(":") === true && !/\p{Cc}|\ufffd/u.test(user);
}

function attemptDecode(code: string): string | undefined {
  try {
    const bytes = Uint8Array.from(atob(code), (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * Filters each private key in PEM form, also when its end is cut. A text about the start line stays.
 * The body of a key ends at the next BEGIN line, so the loop reads each part one time.
 */
export function privateKeys(text: string): string {
  const source = new Source(text);
  const edits = new Edits(text);
  let start = 0;
  for (;;) {
    PEM_BEGIN.lastIndex = start;
    const begin = PEM_BEGIN.exec(text);
    if (!begin) break;
    const from = PEM_BEGIN.lastIndex;
    PEM_LINE.lastIndex = from;
    const line = PEM_LINE.exec(text);
    const after = line ? PEM_LINE.lastIndex : text.length;
    source.count(after - start);
    if (source.over) {
      edits.replace(start, text.length);
      break;
    }
    let end = after;
    if (!line?.[0].startsWith("-----END")) {
      end = line ? line.index : text.length;
      if (!isKeyBody(text.slice(from, end))) {
        start = from;
        continue;
      }
    }
    edits.replace(begin.index, end);
    start = end;
  }
  return edits.finish();
}

// True for the text after the first line of a key that has no last line. Each row can have other text
// before it, for example the time of a log. A sentence about the first line can have a long path or the
// name of an error, so only a row with a capital, a small letter and a digit is always a part of a key.
function isKeyBody(text: string): boolean {
  const body = text.slice(PEM_GAP.exec(text)![0].length);
  const hasHeader = PEM_HEADER.test(body);
  for (const { 0: row, index } of body.matchAll(PEM_ROW)) {
    if (!row.startsWith("/") && /\d/.test(row) && /[a-z]/.test(row) && /[A-Z]/.test(row))
      return true;
    // "InvalidKeyException:" is the start of a message.
    if ((!index || hasHeader) && body.charAt(row.length + index) !== ":") return true;
  }
  // A limit can cut the body after some characters.
  const end = body.length - (body.endsWith("...") ? 3 : body.endsWith("…") ? 1 : body.length);
  let start = end;
  while (start > 0 && isBase64(body.charCodeAt(start - 1))) start--;
  if (start === end) return false;
  return !start || (hasHeader && /^(?:[\n\r]|\\[nr])/.test(body.slice(start - 1, start + 1)));
}

/** The text up to the first private key with no end. It is for a text that is cut. */
export function beforeKey(text: string): string {
  const [before] = text.split(PEM_BEGIN, 1);
  return before === text ? text : before + FILTERED;
}

/** The index of the path in a URL: after the scheme and the authority. */
export const pathStart = (url: string): number =>
  /^[a-z][a-z\d+.-]*:\/\/[^/]*/i.exec(url)?.[0].length ?? 0;

/**
 * A part of a path is token-like when it has 32 or more characters, a digit, three or fewer "-" and
 * "_", and is not a UUID. A shorter token stays.
 */
export const isTokenLike = (part: string): boolean =>
  /^[\w-]{32,}$/.test(part) &&
  /\d/.test(part) &&
  part.replace(/[^-_]/g, "").length <= 3 &&
  !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(part);
