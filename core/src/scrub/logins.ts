// The login of a URL or of a host: https://ana@example.com:hunter2@host and ana:hunter2@host.com,
// also in percent-encoded text. An email address stays, so these rules must tell a password from the
// name of an address.

import { Edits, FILTERED, isDigit, isSpace, isWord, oneOf } from "./work";

// The text between the scheme and the login of a URL. JSON text can have "\/".
const URL_START = /:\\*\/\\*\//g;
// The same in percent-encoded text, also when the text is encoded two times.
const ENCODED_URL_START = /(?::|%(?:25)*3a)(?:%(?:25)*2f){2}/gi;

const ENCODED_COLON = /%(?:25)*3a/gi;
const ENCODED_AT = /%(?:25)*40/gi;
// The characters of a password in percent-encoded text, with no ":".
const ENCODED_PASSWORD =
  /(?:[\w.~+!*$-]|%(?:25)*(?:[489a-f][\da-f]|2[1-9a-f]|3[\db-f]|5[\da-f]|6[\da-f]|7[\da-e]))+/iy;
const HOST_AT = /(?:[a-z\d-]+\.)+[a-z]{2,}/iy;
const HOST = /^(?:[a-z\d-]+\.)+[a-z]{2,}$/i;
const ADDRESS = /^(?:\d{1,3}\.){3}\d{1,3}$/;

// The words before a colon and an address: to:ana@example.com.
const LABELS =
  /(?:^|[^a-z])(?:mailto|emails?|mail|correo|to|from|b?cc|customer|contact|recipient|sender|sips?|acct|xmpp)$/i;
// More words before an "=" and an address: log:user=ana@example.com.
const NAMES = /(?:^|[^a-z])(?:user|username|login|owner|author)$/i;

// The marks between two parts of a text such as 10:30,ana@example.com. A password can also have them.
const MARKS = /[,;&?#(|]/;
// More marks of a password. In other texts, they are around an address or in a path, for example
// <ana@example.com> and localhost:80/users/ana@example.com.
const BRACKETS = /[)/[\]{}'"`<>\\]/;

const MAX_PORT_DIGITS = 5;
/** The longest part of a time after its last ":", for example 55.123456+00. */
const MAX_SECONDS = 16;

/** True for a full host: db.example.com, localhost and 10.0.0.5. */
export const isHost = (text: string): boolean =>
  text.toLowerCase() === "localhost" || HOST.test(text) || ADDRESS.test(text);

/** Filters the logins of URLs in a text with "@" and ":". The host stays. */
export const urlLogins = (text: string): string => ofUrls(text, false);
/** The same for a text with %40 or %2540 in the place of "@". */
export const encodedUrlLogins = (text: string): string => ofUrls(text, true);

const IS_HEX = /^[\da-f]{2}$/i;

// The character at the index and the index after it. In encoded text, %40 and %2540 are "@".
function character(text: string, index: number, encoded: boolean): [char: string, next: number] {
  const char = text.charAt(index);
  if (!encoded || char !== "%") return [char, index + 1];
  let at = index + 1;
  while (text.startsWith("25", at) && IS_HEX.test(text.slice(at + 2, at + 4))) at += 2;
  const hex = text.slice(at, at + 2);
  return IS_HEX.test(hex)
    ? [String.fromCharCode(Number.parseInt(hex, 16)), at + 2]
    : [char, index + 1];
}

function decoded(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; ) {
    const [char, next] = character(text, index, true);
    out += char;
    index = next;
  }
  return out;
}

/** The login of one URL. */
interface Login {
  /** The start and the end of the first ":". */
  colon?: [start: number, end: number];
  /** The start of the last "@". */
  at?: number;
  /** The user has an "@". */
  hasAddress?: boolean;
  /** The index where the search for the next URL starts. */
  end: number;
}

// Reads the login that starts at the index. It goes to the last "@" before a "/", a "?", a "#", a
// quote or white space.
//
// A password can also have these marks, but no white space. So the login goes on after a mark when
// the text before the mark is not a host or a port, and more text with an "@" follows.
function readLogin(text: string, start: number, encoded: boolean): Login {
  const login: Login = { end: start };
  // The text after the last "@" or after a ":".
  let piece = start;
  let afterColon = false;
  let hasDot = false;
  // It is a port, or a part of an address of IP version 6.
  let isPort = true;
  const begin = (at: number, colon: boolean) => {
    piece = at;
    afterColon = colon;
    hasDot = false;
    isPort = true;
  };
  let index = start;
  while (index < text.length) {
    const [char, next] = character(text, index, encoded);
    if (char === "<" || char === ">" || isSpace(char.charCodeAt(0))) break;
    // In encoded text, this mark ends the parameter that has the URL.
    if (encoded && next === index + 1 && (char === "&" || char === '"' || char === "'")) break;
    if (char === "@") {
      login.at = index;
      begin(next, false);
    } else if (char === ":" && startsUrl(text, next, encoded)) {
      break;
    } else if (char === ":" && (!login.colon || login.at !== undefined)) {
      if (!login.colon) {
        login.colon = [index, next];
        login.hasAddress = login.at !== undefined;
      }
      begin(next, true);
    } else if ("/?#\"'`".includes(char)) {
      const isEnd = afterColon
        ? isPort
        : hasDot || text.slice(piece, index).toLowerCase() === "localhost";
      if ((login.at === undefined && !login.colon) || isEnd) break;
    } else {
      hasDot ||= char === ".";
      isPort &&= isDigit(char.charCodeAt(0)) || "[]:\\".includes(char);
    }
    index = next;
  }
  login.end = index;
  return login;
}

// True for the two "/" of a URL. They come after its first ":".
function startsUrl(text: string, start: number, encoded: boolean): boolean {
  let index = start;
  for (let count = 0; count < 2; count++) {
    while (text[index] === "\\") index++;
    const [char, next] = character(text, index, encoded);
    if (char !== "/") return false;
    index = next;
  }
  return true;
}

// Filters the password of each URL. If the user is an address, or if the login has no password, the
// full login is filtered: it can be a token.
function ofUrls(text: string, encoded: boolean): string {
  const start = encoded ? ENCODED_URL_START : URL_START;
  const edits = new Edits(text);
  start.lastIndex = 0;
  for (let found = start.exec(text); found; found = start.exec(text)) {
    if (!isWord(text.charCodeAt(found.index - 1))) continue;
    const from = found.index + found[0].length;
    const { colon, at, hasAddress, end } = readLogin(text, from, encoded);
    start.lastIndex = end;
    if (at === undefined) continue;
    let secret = from;
    if (colon && colon[0] < at) {
      const isAddress = hasAddress || text.slice(from, colon[0]).includes("%40");
      if (!isAddress) secret = colon[1];
    } else if (/[,;()[\]]/.test(text.slice(from, at))) {
      // A list of hosts is not a login.
      continue;
    }
    if (secret < at && text.slice(secret, at) !== FILTERED) edits.replace(secret, at);
  }
  return edits.finish();
}

/** The user, the password and the host of a login with no scheme. */
interface HostLogin {
  start: number;
  user: string;
  /** The start and the end of the password. */
  from: number;
  to: number;
  end: number;
}

const isUser = /* @__PURE__ */ oneOf(
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._%+-",
);
const isEncodedUser = /* @__PURE__ */ oneOf(
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._+-",
);
// Not a ":" and not white space.
const isPart = (code: number): boolean =>
  code !== 58 && (code < 128 ? code > 32 : !/\s/.test(String.fromCharCode(code)));

// The end of the host that starts at the index, or 0.
function hostEnd(text: string, start: number, limit: number): number {
  HOST_AT.lastIndex = start;
  const found = HOST_AT.exec(text);
  if (!found) return 0;
  const end = start + found[0].length;
  if (end <= limit) return end;
  HOST_AT.lastIndex = 0;
  const cut = HOST_AT.exec(text.slice(start, limit));
  return cut ? start + cut[0].length : 0;
}

// The first user:password@host.com from the index and before the limit. The password goes to the
// last "@" before a host. One pattern for this costs quadratic time.
function findLogin(
  text: string,
  index: number,
  limit: number,
  encoded: boolean,
): HostLogin | undefined {
  ENCODED_COLON.lastIndex = index;
  for (let at = index; ; ) {
    let colon: number;
    let from: number;
    if (encoded) {
      const found = ENCODED_COLON.exec(text);
      if (!found) return undefined;
      colon = found.index;
      from = colon + found[0].length;
    } else {
      colon = text.indexOf(":", at);
      if (colon < 0) return undefined;
      from = colon + 1;
    }
    at = from;
    if (from >= limit) return undefined;
    let end = from;
    const ats: [start: number, end: number][] = [];
    if (encoded) {
      ENCODED_PASSWORD.lastIndex = from;
      end += ENCODED_PASSWORD.exec(text)?.[0].length ?? 0;
      for (const mark of text.slice(from, Math.min(end, limit)).matchAll(ENCODED_AT))
        ats.push([from + mark.index, from + mark.index + mark[0].length]);
    } else {
      while (end < limit && isPart(text.charCodeAt(end))) {
        if (text[end] === "@") ats.push([end, end + 1]);
        end++;
      }
    }
    for (const [to, host] of ats.reverse()) {
      if (to <= from) continue;
      const last = hostEnd(text, host, limit);
      if (!last) continue;
      const isName = encoded ? isEncodedUser : isUser;
      let start = colon;
      while (start > index && isName(text.charCodeAt(start - 1))) start--;
      return { start, user: text.slice(start, colon), from, to, end: last };
    }
  }
}

/**
 * Filters the password of user:password@host.com. An address after a label stays, but not before a
 * port or a path: email:ana@example.com. The rules for a key with a value come first, because they
 * can filter more: password: a:b@host.com.
 */
export function hostLogins(text: string, encoded: boolean): string {
  const edits = new Edits(text);
  let index = 0;
  let limit = text.length;
  for (;;) {
    const found = findLogin(text, index, limit, encoded);
    if (!found) break;
    const { start, user, from, to } = found;
    const password = text.slice(from, to);
    if (limit === text.length) {
      const end = stringEnd(password);
      if (end >= 0) {
        // The text has a login before the end of the string, or no login.
        index = start;
        limit = from + end;
        if (!findLogin(text, index, limit, encoded)) {
          index = limit;
          limit = text.length;
        }
        continue;
      }
    }
    index = Math.max(found.end, limit < text.length ? limit : 0);
    limit = text.length;
    let end = to;
    let clear = encoded ? decoded(password) : password;
    const [mark, next] = character(text, found.end, encoded);
    const [after] = character(text, next, encoded);
    let isServer = mark === "/" || (mark === ":" && isDigit(after.charCodeAt(0)));
    if (!encoded && isList(clear)) {
      // Only the first address of a list can be a login.
      isServer = false;
      clear = clear.slice(0, clear.indexOf("@"));
      end = from + clear.length;
    }
    if (BRACKETS.test(clear)) {
      if (!isPasswordWithBrackets(user, clear, text.slice(Math.max(start - 40, 0), start), mark)) {
        // A login can start in this text: smtp://ana@a.test:hunter2@b.test.
        const last = encoded ? password.lastIndexOf("%") : lastMark(password, BRACKETS);
        index = from + last + 1;
        continue;
      }
      isServer = true;
    }
    // Mailer::send(ana@example.com)
    if (!user && text[start - 1] === ":" && clear.split(MARKS).every(isMailbox)) continue;
    if (isPassword(user, clear, isServer)) edits.replace(from, end);
  }
  return edits.finish();
}

// The index of the last character that matches, or -1.
function lastMark(text: string, marks: RegExp): number {
  for (let index = text.length - 1; index >= 0; index--)
    if (marks.test(text.charAt(index))) return index;
  return -1;
}

// The end of the string or of the tag that has the login, or -1: the first quote in ab","c":1. A quote
// before more text is a part of a password.
const stringEnd = (password: string): number => {
  const end = password.slice(1).search(/["'`](?:$|[,;)\]}>\\])|<\//);
  return end < 0 ? -1 : end + 1;
};

// Tells if the text between a colon and an "@" is a password, when it has a mark of BRACKETS. `before`
// is the text before the user, and `after` is the character after the host.
function isPasswordWithBrackets(
  user: string,
  text: string,
  before: string,
  after: string,
): boolean {
  const isUrl = before.endsWith("/");
  // "email":"ana@example.com", to:<ana@example.com> and https://a.test/ana@example.com
  if (BRACKETS.test(text.charAt(0)) && !isUrl) return false;
  // A key in quotes and a method of a class: "id":7,"ana@example.com" and A::b{ana@a.test}
  if (!user && !/(?:^|[\s=,;(@])$/.test(before)) return false;
  const at = lastMark(text, BRACKETS);
  if (at < 0) return true;
  const last = text.slice(at + 1);
  if (isUrl) {
    // https://a.test/a:b/c@d.test and http://web:80/users/ana@example.com. The server of a database
    // has no such path.
    const isServer = before.endsWith("://") && !/(?:https?|wss?):\/\/$/.test(before);
    const name = last.split(/[@=,;&?#]/).pop()!;
    // The rule for the URLs already filtered the login of the URL.
    return !text.includes(FILTERED) && (isServer || !isMailbox(name));
  }
  if (!isMailbox(last)) return true;
  // to:Ana<ana@example.com> and x:'ana@example.com'
  const open = text.charAt(at);
  const pairs: Record<string, string> = { "<": ">", ">": "<", "[": "]", "{": "}" };
  if (open !== "/" && after === (pairs[open] ?? open)) return false;
  const first = text.split(BRACKETS)[0]!;
  // localhost:8080/users/ana@example.com, app.php:12)ana@example.com and 10:30]ana@example.com
  const isHostName = user.includes(".") || /(?:^|[^a-z])localhost$/i.test(user);
  const isPort = isHostName && /^\d+$/.test(first) && first.length <= MAX_PORT_DIGITS;
  const isTime = /^\d+$/.test(user) && /^\d/.test(first) && first.length <= MAX_SECONDS;
  return !(isPort || isTime || LABELS.test(user));
}

// True for ana@example.com,eva: a list of addresses with no last host.
function isList(text: string): boolean {
  const parts = text.split(/[,;]/);
  return (
    parts.length > 1 &&
    isMailbox(parts.pop()!) &&
    parts.every((part) => {
      const at = part.indexOf("@");
      return at >= 0 && isMailbox(part.slice(0, at)) && HOST.test(part.slice(at + 1));
    })
  );
}

// True when the text between a colon and the "@" of a host is not the name of an address.
function isPassword(user: string, text: string, isServer: boolean): boolean {
  if (isServer) return true;
  if ((!user || LABELS.test(user)) && text.split(/[,;]/).every(isMailbox)) return false;
  const at = lastMark(text, MARKS);
  const last = text.slice(at + 1);
  const sign = last.indexOf("=");
  const name = last.slice(0, sign);
  if (at < 0) {
    // log:email=ana@example.com
    const isName = sign >= 0 && (LABELS.test(name) || NAMES.test(name));
    return !(isName && isMailbox(last.slice(sign + 1)));
  }
  // status:active,owner=ana@example.com
  if (sign >= 0) return !(/^[a-z_]{2,}$/i.test(name) && isMailbox(last.slice(sign + 1)));
  // 10:30:55.123Z,ana@example.com and db.test:5432,ana@example.com
  const before = text.slice(0, at);
  const isTime =
    /^\d+$/.test(user) && before.length <= MAX_SECONDS && /^\d[\d.+\-Z]*$/.test(before);
  const isPort = user.includes(".") && /^\d+$/.test(before) && before.length <= MAX_PORT_DIGITS;
  return !((isTime || isPort) && isMailbox(last));
}

// True for a text that looks like the name of a mailbox. A text with upper case, lower case and
// digits looks like a password.
const isMailbox = (text: string): boolean =>
  /^[\w.%+-]+$/.test(text) && !(/[A-Z]/.test(text) && /[a-z]/.test(text) && /\d/.test(text));
