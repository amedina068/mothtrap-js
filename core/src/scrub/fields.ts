// The rules for a key with a value in a text: "password": "x", password=x, password: x,
// <password>x</password> and --password x. The key rules decide which value becomes [Filtered].
//
// The scan looks for the sign between a key and its value, and then reads the key before the sign and
// the value after it. A key ends at the sign before it, and the scan goes on after a value that it
// filters. So each rule reads a character a fixed number of times. `Source` stops a hostile text that
// finds an exception.

import { isJson, jsonEnd, jsonKeys, valueEnd as jsonValueEnd } from "./json";
import {
  Facts,
  isCode,
  isCodeOrKey,
  isMessage,
  isPassword,
  isShortMessage,
  type Secret,
} from "./keys";
import { isHost } from "./logins";
import type { Rules } from "./rules";
import { Edits, FILTERED, isSpace, isWord, oneOf, parse, Source, type Test } from "./work";

/** The longest key in quotes and the longest value in parentheses. */
const MAX_SHORT = 256;

/**
 * Applies the key rules to free text. JSON text also gets the rules of `jsonKeys`, which know the
 * parent of a key. `depth` is the number of JSON strings around the text.
 */
export function keyValues(text: string, parent: string, depth: number, rules: Rules): string {
  if (!isJson(text)) return new Scan(text, rules, 0).run();
  const clean = jsonKeys(text, parent, false, depth, rules);
  return new Scan(clean, rules, jsonEnd(new Source(clean))).run();
}

type Sign = ":" | "=" | ":=" | "=>";

/** A quote with the backslashes before it. A quote in JSON text in JSON text has one or more. */
interface Quote {
  char: string;
  slashes: number;
  length: number;
}

const isQuoteCode = /* @__PURE__ */ oneOf("\"'`");
const isQuote = (char: string): boolean => char !== "" && "\"'`".includes(char);
const isSlash: Test = (code) => code === 92;
const isColon: Test = (code) => code === 58;
const isEqual: Test = (code) => code === 61;
const isSignCode: Test = (code) => code === 58 || code === 61;
const isBlank: Test = (code) => code === 32 || code === 9;
const isLineEnd: Test = (code) => code === 10 || code === 13;
const NAME_MARKS = /* @__PURE__ */ oneOf("_.-$%~[]");
// A character of a key with no quotes. A letter that is not ASCII is also a part of a key.
const isName: Test = (code) => isWord(code) || code > 127 || NAME_MARKS(code);
const isTagName: Test = (code) => isName(code) || code === 58;
const VALUE_MARKS = /* @__PURE__ */ oneOf("!$#@%^*_+-/~");
const HOST_MARKS = /* @__PURE__ */ oneOf("abcdefghijklmnopqrstuvwxyz0123456789.-");
const JSON_ENDS = /* @__PURE__ */ oneOf(",}]\\");
const NEXT_ENDS = /* @__PURE__ */ oneOf("&,;<>");

const isIn = (char: string, chars: string): boolean => char !== "" && chars.includes(char);
const isSpaceChar = (char: string): boolean => char !== "" && isSpace(char.charCodeAt(0));

function quoteAt(source: Source, index: number): Quote | undefined {
  const slashes = source.run(index, isSlash);
  const char = source.at(index + slashes);
  return isQuote(char) ? { char, slashes, length: slashes + 1 } : undefined;
}

/** The key before a sign. */
interface Key {
  name: string;
  quote?: Quote | undefined;
  /** White space comes between the key and the sign. */
  spaced: boolean;
  /** The character before a key with no quotes. */
  before: string;
  secret: Secret;
}

class Scan {
  private readonly source: Source;
  private readonly edits: Edits;
  /** True when the text has a parameter of an OAuth request. */
  private oauth: boolean | undefined;
  /** The last value that `isParameter` read, and true when &name= comes after it. */
  private nextPair = { start: 0, end: 0, isPair: false };
  /** The end of the last value that the scan filtered. No key starts before it. */
  private floor = 0;
  /** No "key: value" before this index has a secret value. */
  private clear = 0;
  /** No ")" comes between a value and this index. */
  private noClose = 0;
  /** No "=" comes between a Digest header and this index. */
  private noEqual = 0;
  /** Each header value that starts before this index has [Filtered]. */
  private headerClear = 0;
  /** The last text with no white space that `lastAt` read, and the index of its last "@". */
  private lastRun = { start: 0, end: 0, at: -1 };

  /** The text before `jsonEnd` is JSON. */
  constructor(
    private readonly text: string,
    private readonly rules: Rules,
    private readonly jsonEnd: number,
  ) {
    this.source = new Source(text);
    this.edits = new Edits(text);
  }

  run(): string {
    const { source } = this;
    let index = 0;
    for (;;) {
      const at = source.find(index, source.length, isSignCode);
      // After the limit, `run` of the source returns the rest of the text.
      if (at < 0 || source.over) break;
      const char = source.at(at);
      const after = source.at(at + 1);
      let sign: Sign;
      if (char === ":") {
        if (after === ":") {
          index = at + source.run(at, isColon);
          continue;
        }
        sign = after === "=" ? ":=" : ":";
      } else if (after === ">") sign = "=>";
      else {
        if (after === "=") {
          // a == b and a === b compare two values. But the value of token==x is "=x".
          const end = at + source.run(at, isEqual);
          const before = source.at(at - 1);
          const next = source.at(end);
          if (!before || isSpaceChar(before) || !next || isSpaceChar(next)) {
            index = end;
            continue;
          }
        }
        sign = "=";
      }
      index = at + sign.length;
      const key = this.key(at, sign);
      let end: number | undefined;
      if (key && this.isSecret(key, sign, index)) {
        if (key.secret === "unclear") key.secret = "yes";
        end = this.value(key, sign, index);
      }
      if (source.over) break;
      if (end !== undefined) {
        this.floor = end;
        index = end;
      } else if (after === "=") index = at + 1 + source.run(at + 1, isEqual);
    }
    // The rules did not read the text after the last sign.
    if (source.over) this.edits.replace(index, source.length);
    return this.edits.finish();
  }

  // The count of characters before `end`, and not before `floor`, that match.
  private back(end: number, matches: Test): number {
    return this.source.back(this.floor, end, matches);
  }

  // Reads the sensitive key that ends before the sign.
  private key(signAt: number, sign: Sign): Key | undefined {
    const { source, text, rules, floor } = this;
    const space = this.back(signAt, isSpace);
    let end = signAt - space;
    if (end <= floor) return undefined;
    if (source.at(end - 1) === ")") {
      if (sign === "=" && source.at(signAt + 1) === "(") return this.column(end - 1);
      end--;
    }
    if (end > floor && isQuote(source.at(end - 1))) return this.quotedKey(end, space > 0, sign);
    if (/[\n\r]/.test(text.slice(end, signAt))) return undefined;
    const start = end - this.back(end, isName);
    let name = text.slice(start, end);
    if (!name) return undefined;
    let secret = rules.textRule(name);
    // "access key: x" and "security code = x".
    if (
      secret !== "yes" &&
      start > floor + 1 &&
      source.at(start - 1) === " " &&
      /^(?:key|code|number|id)$/i.test(name)
    ) {
      const two = text.slice(start - 1 - this.back(start - 1, isName), end);
      if (two.length <= MAX_SHORT && rules.textRule(two) === "yes") [name, secret] = [two, "yes"];
    }
    if (secret !== "yes" && name.includes("%5")) {
      name = name.replace(/%5B/gi, "[").replace(/%5D/gi, "]");
      // Only a query and a form have these escapes.
      secret = rules.ofInput().textRule(name);
    }
    if (secret === "no" && this.isParameter(name, start, signAt, sign))
      secret = rules.ofInput().textRule(name);
    if (secret === "no") return undefined;
    return { name, spaced: space > 0, before: source.at(start - 1), secret };
  }

  // Looks at the value of a key when the name does not tell enough. The value starts at or after `at`.
  private isSecret(key: Key, sign: Sign, at: number): boolean {
    const { source, text } = this;
    const start = at + source.run(at, isSpace);
    if (sign === ":" && key.quote?.char === '"' && !key.quote.slashes && at <= this.jsonEnd) {
      // jsonKeys knows the parent "errors" of "password": ["The password is too short."].
      const value = parse(text.slice(start, jsonValueEnd(source, start)));
      if (value !== undefined) {
        if (isMessageValue(value)) return false;
        if (key.secret === "unclear") return new Facts(key.name).holdsSecret(value);
      }
    }
    if (key.secret !== "unclear") return true;
    // The start of a value tells if it is random.
    const quote = quoteAt(source, start);
    const from = start + (quote?.length ?? 0);
    const rest = text.slice(from, from + MAX_SHORT);
    const end = rest.search(quote ? new RegExp(quote.char) : /[\s"'`]/);
    const value = end < 0 ? rest : rest.slice(0, end);
    return new Facts(key.name).isSecretText(quote ? value : firstValue(value));
  }

  // True when "code" or "key" before a sign is a parameter of a query or a form, for example in
  // /login?code=x, in code=x&state=y and in the text of an OAuth request. In other texts,
  // code=card_declined is the cause of an error.
  private isParameter(name: string, start: number, signAt: number, sign: Sign): boolean {
    if (this.rules.input || !isCodeOrKey(name)) return false;
    const { source, text } = this;
    if (/(?:[?&#]|&amp;)$/.test(text.slice(Math.max(start - 5, 0), start))) return true;
    if (sign === "=") {
      const at = signAt + 1;
      // Many keys can have the same text after them. The scan reads it one time.
      if (at < this.nextPair.start || at > this.nextPair.end || !this.nextPair.end) {
        const end =
          at + source.run(at, (code) => !(NEXT_ENDS(code) || isSpace(code) || isQuoteCode(code)));
        const next = end + 1 + source.run(end + 1, isName);
        const isPair = source.at(end) === "&" && source.at(next) === "=";
        this.nextPair = { start: at, end, isPair };
      }
      if (this.nextPair.isPair) return true;
    }
    return isCode(name) && this.isOauth();
  }

  private isOauth(): boolean {
    this.oauth ??= hasOauth(this.text);
    return this.oauth;
  }

  // Reads a key in quotes. `end` is the index after its last quote.
  private quotedKey(end: number, spaced: boolean, sign: Sign): Key | undefined {
    const { source, rules, floor } = this;
    const char = source.at(end - 1);
    const slashes = this.back(end - 1, isSlash);
    const nameEnd = end - 1 - slashes;
    const from = Math.max(floor, nameEnd - MAX_SHORT);
    const start =
      nameEnd -
      source.back(
        from,
        nameEnd,
        (code) => !(isQuoteCode(code) || isSlash(code) || isLineEnd(code)),
      );
    if (
      start === nameEnd ||
      start <= floor ||
      source.at(start - 1) !== char ||
      this.back(start - 1, isSlash) !== slashes
    )
      return undefined;
    const name = this.text.slice(start, nameEnd);
    // jsonKeys knows the parent of a key such as "code", and the fields of "session". It reads only
    // the keys in quotes before a colon.
    const isJsonKey = end <= this.jsonEnd && char === '"' && sign === ":";
    if (isJsonKey && /^(?:common|fields)$/.test(rules.rule(name, ""))) return undefined;
    let secret = rules.textRule(name);
    if (secret === "no" && !isJsonKey && !rules.input && isCode(name) && this.isOauth())
      secret = rules.ofInput().textRule(name);
    if (secret === "no") return undefined;
    return { name, quote: { char, slashes, length: slashes + 1 }, spaced, before: "", secret };
  }

  // Reads the columns of a database error: Key (user_id, token)=(5, x). The key is sensitive when one
  // of the columns is sensitive.
  private column(end: number): Key | undefined {
    const from = Math.max(this.floor, end - MAX_SHORT);
    const start = end - this.source.back(from, end, (code) => code !== 40 && code !== 41);
    if (this.source.at(start - 1) !== "(") return undefined;
    const name = this.text
      .slice(start, end)
      .split(",")
      .map((part) => part.trim().replace(/^"+|"+$/g, ""))
      .find((part) => this.rules.textRule(part) === "yes");
    return name === undefined ? undefined : { name, spaced: false, before: "", secret: "yes" };
  }

  // Filters the value that starts at or after `index`. It returns the end of the value, or undefined
  // when the value stays.
  private value(key: Key, sign: Sign, index: number): number | undefined {
    const { source } = this;
    // token=="x"
    const isTwice = sign === "=" && source.at(index) === "=" && quoteAt(source, index + 1);
    const at = isTwice ? index + 1 : index;
    const line = source.run(at, isBlank);
    const prose = !key.quote && (sign === ":" || sign === "=>");
    // Node writes a long value in quotes on the line after its key, with spaces before it. In other
    // prose, the next line is not the value.
    const all = source.run(at, isSpace);
    const isNext = isBlank(source.code(at + all - 1)) && quoteAt(source, at + all);
    const space = prose && !isNext ? line : all;
    const quote = quoteAt(source, at + space);
    if (quote) {
      // code: 'E1' is prose, and code = 'x' is not.
      const isCommon = sign === "=" || (sign === ":" && key.quote);
      if ((key.secret === "common" && !isCommon) || (prose && this.isParserError(key, at)))
        return undefined;
      const start = at + space + quote.length;
      if (!key.quote && this.closes(at + space, quote)) return undefined;
      const end = valueEnd(source, start, quote);
      return this.isPlain(start, end, quote) ? undefined : this.filter(start, end);
    }
    if (sign === ":" || sign === "=>") {
      if (key.secret === "common") return undefined;
      if (key.quote) return this.jsonValue(key, key.quote, at + space);
      if (sign === ":") return this.prose(key, at + space);
      // print_r of PHP: [password] => hunter@db.test.
      if (!isPassword(key.name)) return undefined;
      const end = this.loginEnd(key, at + space, this.bareEnd(at + space, false));
      return end === undefined ? undefined : this.filter(at + space, end);
    }
    const isTight = sign === "=" && !key.spaced;
    // In "password= user=ana", the password is empty.
    if ((isTight && line) || line < space || (key.secret === "common" && !isTight))
      return undefined;
    return this.assigned(key, at + line);
  }

  // True for an empty text and for true, false or null in quotes. When more text touches the last
  // quote, the value is not clear: ''x''.
  private isPlain(start: number, valueStop: number, quote: Quote): boolean {
    const { source } = this;
    // In SQL, '' starts a text or is an empty text. `valueEnd` reads it as a quote in a text.
    const isTwo = quote.char === "'" && !quote.slashes && source.at(start) === "'";
    const end = isTwo ? start : valueStop;
    if (!isPlainText(this.text.slice(start, end)) || end >= source.length) return false;
    const after = end + quote.length;
    const space = source.run(after, isSpace);
    const char = source.at(after + space);
    return !char || isIn(char, ",;)]}&<>") || (space > 0 && !isQuote(char) && !isIn(char, "\\+.|"));
  }

  // True when the quote after a sign ends the text around the key, so the value is empty:
  // url="https://a.test/?token=" password="x". If the scan reads it as the start of a value, the
  // value goes to the start of the next one, and the next secret stays.
  private closes(at: number, quote: Quote): boolean {
    const { source } = this;
    const start = at + quote.length;
    const first = source.at(start);
    if (first && !isSpaceChar(first) && !isIn(first, ",;:.&()[]{}<>/?|+\"'`")) return false;
    const end = nextQuote(source, start, quote);
    // password="" has an empty value.
    if (end === start && end < source.length) return false;
    const isInside = this.isInside(at, quote);
    if (end >= source.length) return isInside;
    // This quote ends the text around both quotes.
    if (source.run(end, isSlash) !== quote.slashes)
      return isInside && !/[\p{L}\p{N}]/u.test(this.text.slice(start, end));
    // The next quote starts a text when a sign or a space is before it.
    const before = source.at(end - 1);
    const opens = isSpaceChar(before) || isIn(before, "=:({[,");
    const next = end + quote.length;
    const after = source.at(next);
    if (isInside) return opens || (after !== "" && isWord(after.charCodeAt(0)));
    if (!opens || !after || isSpaceChar(after) || isIn(after, ",;)]}")) return false;
    // The secret can have the form of a key: password="&hunter2=". Then the text up to the next quote
    // is not a value. The server does not look at it.
    const stop = nextQuote(source, next, quote);
    return (
      (stop === source.length || /^[\s,;)\]}&>/"'`\\]?$/.test(source.at(stop + quote.length))) &&
      !NO_VALUE.test(this.text.slice(next, stop))
    );
  }

  // True when the last quote of the same form before `at` starts a text.
  private isInside(at: number, quote: Quote): boolean {
    const { source, floor } = this;
    const code = quote.char.charCodeAt(0);
    for (let end = at; ; ) {
      const index = source.findBack(floor, end, (other) => other === code);
      if (index < 0) return false;
      const slashes = this.back(index, isSlash);
      const start = index - slashes;
      if (slashes === quote.slashes) {
        // The quote at `floor` ends the value that the scan filtered.
        if (floor && start === floor) return false;
        const before = source.at(start - 1);
        return !before || isSpaceChar(before) || isIn(before, "=:({[,<>");
      }
      end = start;
    }
  }

  // "Unexpected token: '}'" tells about the text that a parser reads.
  private isParserError(key: Key, at: number): boolean {
    return (
      key.name.toLowerCase() === "token" &&
      /expected token:$/i.test(this.text.slice(Math.max(at - 17, 0), at))
    );
  }

  // The value after a key in quotes and ":". A word with no quotes, such as null or active, tells
  // nothing about a secret.
  private jsonValue(key: Key, quote: Quote, at: number): number | undefined {
    const { source, text } = this;
    if (this.isBlock(at)) {
      const end = blockEnd(source, at);
      return isPlain(text.slice(at, end)) ? undefined : this.filter(at, end, quote);
    }
    const end =
      at + source.run(at, (code) => !(isSpace(code) || isQuoteCode(code) || JSON_ENDS(code)));
    const value = text.slice(at, end);
    return /\d/.test(value) && !stays(key.name, value) ? this.filter(at, end, quote) : undefined;
  }

  // The value after "=".
  private assigned(key: Key, at: number): number | undefined {
    const { source, text } = this;
    if (source.at(at) === "(") {
      const last = at + 1 + MAX_SHORT * 4;
      const from = Math.min(Math.max(this.noClose, at + 1), last);
      const end = source.find(from, last, (code) => code === 41);
      if (end < 0) this.noClose = last;
      if (end > at + 1) {
        const cut = this.cutEnd(key, end);
        if (cut !== undefined) return this.filter(at, cut);
        return text.slice(at + 1, end) === FILTERED ? undefined : this.filter(at + 1, end);
      }
    }
    let end: number;
    if (this.isBlock(at) && key.secret === "yes") end = blockEnd(source, at);
    else {
      const isParameter = isIn(key.before, "?&;");
      end = this.bareEnd(at, isParameter);
      // authorization=Basic x
      const next = end + source.run(end, (code) => code === 32);
      if (next > end && SCHEME.test(text.slice(at, end))) {
        const last = this.bareEnd(next, isParameter);
        if (this.isToken(next, last)) end = last;
      }
    }
    const value = text.slice(at, end);
    // password=[Filtered]@db.test
    if (value.startsWith(`${FILTERED}@`) && this.isHostAt(at + FILTERED.length + 1))
      return at + FILTERED.length;
    const hasNone = value
      ? /^[a-z]+$/i.test(value) && stays(key.name, value)
      : // password=&user=ana@example.com
        !source.at(at) || source.at(at) === "&";
    if (!hasNone) {
      const cut = this.cutEnd(key, end);
      if (cut !== undefined) return this.filter(at, cut);
    }
    if (value === FILTERED) return end;
    return end === at || stays(key.name, value) ? undefined : this.filter(at, end);
  }

  // The value after a key with no quotes and ":". The text is often prose, for example "password:
  // Required". So the key must end with a strong word, and the value must have 6 or more characters
  // with a letter and a digit. A token must have 16, because a parser writes "unexpected token: name1".
  private prose(key: Key, at: number): number | undefined {
    const { source, text } = this;
    if (this.isBlock(at)) {
      // session: { id: 5 } tells about a session, and token: { value: "x" } has a value.
      const isText = /^.\s{0,64}(?:[\w$-]{1,64}: ?)?\\*["'`]/s.test(text.slice(at, at + 400));
      return isText ? this.filter(at, blockEnd(source, at)) : undefined;
    }
    const header = this.header(key.name, at);
    if (header) return this.filter(header[0], this.cutEnd(key, header[1]) ?? header[1]);
    // The port of a host has no space before it: http://my-secret:8200/v1. With a space, the path is the
    // name of a setting: /prod/db/password: x.
    const isPlace = isIn(key.before, "/@") && !isBlank(source.code(at - 1));
    if (isPlace || at < this.clear) return undefined;
    const strong = this.rules.isStrong(key.name);
    if (!strong && !(isPassword(key.name) && this.lastAt(at) >= 0)) return undefined;
    const end = this.bareEnd(at, false);
    if (SCHEME.test(text.slice(at, end))) {
      // token: Bearer x
      const next = end + source.run(end, isBlank);
      const last = this.bareEnd(next, false);
      if (last > next && this.isToken(next, last)) return this.filter(next, last);
    }
    const login = this.loginEnd(key, at, end);
    if (login !== undefined) return this.filter(at, login);
    if (!strong) return undefined;
    const value = text.slice(at, end);
    const secret =
      value.length >= (/token$/i.test(key.name) ? 16 : 6) &&
      /\d/.test(value) &&
      /[a-z]/i.test(value);
    // No end of this value has a digit and a letter.
    if (!secret && value.length >= 16) this.clear = end;
    // A value with [Filtered] has no other secret, for example "token: password=[Filtered]".
    const filtered = value.lastIndexOf(FILTERED);
    if (filtered >= 0) {
      this.clear = Math.max(this.clear, at + filtered + 1);
      return undefined;
    }
    return secret && !stays(key.name, value) ? this.filter(at, end) : undefined;
  }

  // The end of the value of a login after ":" or "=>": passwd: hunter@db.test. The value that goes to
  // `end` can be a part of it.
  private loginEnd(key: Key, at: number, end: number): number | undefined {
    const value = this.text.slice(at, end);
    if (/^[a-z]*$/i.test(value) && stays(key.name, value)) return undefined;
    const cut = this.cutEnd(key, end);
    if (cut !== undefined) return cut;
    const last = this.lastAt(at);
    if (last < 0 || last >= end || value.includes(FILTERED)) return undefined;
    return this.isHostAt(last + 1) && !/\d/.test(value) ? last : end;
  }

  // The end of a password that has more text after `end`: passwd: a,b=c@db.test. A password can have a
  // "," or an "&", so it goes to the last "@" before white space. The host stays. If no host comes after
  // the "@", the "@" is a part of the password.
  private cutEnd(key: Key, end: number): number | undefined {
    // A token has no "&", and the next parameter can have an "@": token=x&email=ana@b.test.
    if (key.secret !== "yes" || (this.source.at(end) === "&" && !isPassword(key.name)))
      return undefined;
    const last = this.lastAt(end);
    if (last < 0) return undefined;
    return this.isHostAt(last + 1) ? last : this.bareEnd(last + 1, false);
  }

  // The index of the last "@" in the text at the index that has no white space, or -1.
  private lastAt(at: number): number {
    const { source, lastRun } = this;
    if (at >= lastRun.start && at < lastRun.end) return lastRun.at >= at ? lastRun.at : -1;
    let last = -1;
    let index = at;
    for (; index < source.length; index++) {
      const char = source.at(index);
      if (isSpaceChar(char)) break;
      // The end of a tag: <a>password=abc</a><b>ana@b.test</b>.
      if (char === "<" && source.at(index + 1) === "/") break;
      // The end of a string: "password=abc","ana@b.test".
      if (isQuote(char) && !this.hasMore(index)) break;
      if (char === "@") last = index;
    }
    source.count(index - at);
    this.lastRun = { start: at, end: index, at: last };
    return last;
  }

  // True for the name or the number of a host. A capital is a part of a password: @jUh.RMs.
  private isHostAt(at: number): boolean {
    const { source } = this;
    let end = at;
    while (end < at + 253 && HOST_MARKS(source.code(end))) end++;
    const after = source.at(end);
    // @db.test|x is a part of a password.
    return (
      (!after || isSpaceChar(after) || isIn(after, "\"'`:/?#&,;)]}>\\")) &&
      isHost(this.text.slice(at, end).replace(/\.{1,253}$/, ""))
    );
  }

  // The secret of a header with a login, a cookie or a key. A value with no digit and fewer than 16
  // characters is prose, for example "Authorization: missing".
  private header(name: string, at: number): [start: number, end: number] | undefined {
    const [, kind] = /(cookies?|x([-_])api\2key|authorization)$/i.exec(name) ?? [];
    if (!kind || at < this.headerClear) return undefined;
    const { source, text } = this;
    const wordEnd = (from: number) =>
      from +
      source.run(
        from,
        (code) => !(isSpace(code) || isQuoteCode(code) || code === 44 || code === 59),
      );
    const end = wordEnd(at);
    const word = text.slice(at, end);
    const filtered = word.lastIndexOf(FILTERED);
    if (filtered >= 0) {
      this.headerClear = at + filtered + 1;
      return undefined;
    }
    if (/^c/i.test(kind)) {
      let last = end;
      while (source.at(last) === ";") {
        const pair = last + 1 + source.run(last + 1, (code) => code === 32);
        const next = wordEnd(pair);
        if (!text.slice(pair, next).includes("=")) break;
        last = next;
      }
      return last > end || word.includes("=") || this.isToken(at, last) ? [at, last] : undefined;
    }
    if (/^x/i.test(kind)) return this.isToken(at, end) ? [at, end] : undefined;
    const next = end + source.run(end, isBlank);
    if (SCHEME.test(word)) {
      const last = wordEnd(next);
      return this.isToken(next, last) ? [next, last] : undefined;
    }
    if (!/^(?:digest|hawk|oauth|signature|aws4-hmac-sha256)$/i.test(word))
      return this.isToken(at, end) ? [at, end] : undefined;
    // The first parameter comes soon, so the scan reads the full line only when it filters the line.
    const last = next + MAX_SHORT * 4;
    const from = Math.min(Math.max(this.noEqual, next), last);
    const sign = source.find(from, last, (code) => isEqual(code) || isLineEnd(code));
    if (sign < 0) this.noEqual = last;
    return source.at(sign) === "="
      ? [next, next + source.run(next, (code) => !isLineEnd(code))]
      : undefined;
  }

  // True for a value of a header that is not a word.
  private isToken(start: number, end: number): boolean {
    const value = this.text.slice(start, end);
    return !value.includes(FILTERED) && (value.length >= 16 || /\d/.test(value));
  }

  // The end of a value with no quotes. A mark such as "," or ")" is a part of the value only before
  // more text, and "&", "," or ";" is not a part of it before the next "key=".
  private bareEnd(start: number, isParameter: boolean): number {
    const { source } = this;
    let index = start;
    while (index < source.length) {
      const char = source.at(index);
      if (isWord(source.code(index))) {
        index++;
        continue;
      }
      if (char === "[" && this.isFiltered(index)) {
        index += FILTERED.length;
        continue;
      }
      if (char === "<" || char === ">" || isSpaceChar(char)) break;
      if (char === "&" && isParameter) break;
      if ("&,;".includes(char) && (!this.hasMore(index) || this.isNextKey(index + 1))) break;
      if ("()[]{}\"'`".includes(char) && !this.hasMore(index)) break;
      if (char === "\\") {
        const next = index + source.run(index, isSlash);
        const after = source.at(next);
        if (!after || isSpaceChar(after) || isQuote(after)) break;
        index = next;
      } else index++;
    }
    source.count(index - start);
    return index;
  }

  // True when a value can go on after the mark at this index.
  private hasMore(index: number): boolean {
    const code = this.source.code(index + 1);
    return isWord(code) || code > 127 || VALUE_MARKS(code);
  }

  // True when a key and "=" start at this index.
  private isNextKey(index: number): boolean {
    let end = index;
    while (end < index + 65 && isName(this.source.code(end))) end++;
    return end > index && end <= index + 64 && this.source.at(end) === "=";
  }

  // True for the start of an object or of a list, and not of [Filtered].
  private isBlock(at: number): boolean {
    const char = this.source.at(at);
    return char === "{" || (char === "[" && !this.isFiltered(at));
  }

  private isFiltered(at: number): boolean {
    return this.text.startsWith(FILTERED, at);
  }

  // The end of the value, or of a secret that starts in it and ends after it. In
  // password=\"secret="x", the first value has no end, and the quote that ends it starts the next
  // secret.
  private lastEnd(start: number, valueStop: number): number {
    const { source } = this;
    let end = valueStop;
    let index = start;
    while (index <= end) {
      const at = source.find(index, end + 2, isSignCode);
      if (at < 0) break;
      // A sign after the value is a part of it only in user[token]=x and in "token": "x".
      const mark = source.at(end);
      if (at > end + 1 || (at === end + 1 && mark !== "]" && !isQuote(mark))) break;
      const sign: Sign = source.at(at) === ":" ? ":" : source.at(at + 1) === ">" ? "=>" : "=";
      index = at + sign.length;
      const value = index + source.run(index, (code) => code === 32);
      if (value > end + 3) break;
      const quote = quoteAt(source, value);
      if ((!quote && at < end) || this.key(at, sign)?.secret !== "yes") continue;
      if (!quote) {
        if (sign === "=") end = Math.max(end, this.bareEnd(index, false));
        continue;
      }
      if (this.closes(value, quote)) continue;
      const from = value + quote.length;
      let last = stringEnd(source, from, quote);
      if (last === source.length && value < end) {
        last = nextQuote(source, from, quote);
        // Not the start of a string, for example the "'" of "don't".
        if (last === source.length) continue;
      }
      end = Math.max(end, last);
    }
    return end;
  }

  // Puts [Filtered] in the place of the value. `quote` goes around it, so that JSON text stays JSON.
  private filter(start: number, valueStop: number, quote?: Quote): number {
    const end = this.lastEnd(start, valueStop);
    // `run` filters the rest of the text.
    if (this.source.over) return end;
    const mark = quote ? "\\".repeat(quote.slashes) + quote.char : "";
    if (quote || this.text.slice(start, end) !== FILTERED)
      this.edits.replace(start, end, mark + FILTERED + mark);
    return end;
  }
}

// The text between two strings, for example `. Then b=` or `/{b: 'x', c:`.
const NO_VALUE = /^[\s.,;:=!?|>)\]}&]|[\s=:>,([{]$|[=:>][ \t]*\\*["'`]/;
// The word before the one token of an Authorization header.
const SCHEME = /^(?:basic|bearer|token|apikey|negotiate|ntlm)$/i;

// The value before the next "key=" and before the marks of a sentence: "bcrypt" in
// password_type=bcrypt,user=ana.
const firstValue = (text: string): string =>
  text
    .replace(/(?:&|[,;](?=[\w.$%~[\]\u0080-\uffff-]+=)).*$/s, "")
    .replace(/[,;.)\]}]{1,256}$/, "");

// True for a message or a rule of a validation, and for a list of them.
const isMessageValue = (value: unknown): boolean =>
  typeof value === "string"
    ? isMessage(value) || isShortMessage(value)
    : Array.isArray(value) && value.length > 0 && value.every(isMessageValue);

/** True for an empty text and for the text true, false or null. */
export const isPlainText = (text: string): boolean => /^(?:true|false|null)?$/i.test(text);
/** True for a value that is never a secret: isPlainText, an empty list and an empty object. */
export const isPlain = (value: string): boolean =>
  isPlainText(value) || (value.length < 1024 && /^(?:\{\s*\}|\[\s*\])$/.test(value));

/** True for a text with a parameter of an OAuth request. There, "code" is a credential. */
export const hasOauth = (text: string): boolean =>
  /grant_type|redirect_uri|code_verifier/.test(text);

/**
 * True for a value with no quotes that tells nothing: an empty value, a placeholder of a query or of a
 * template, and a number of tokens.
 */
export const stays = (key: string, value: string): boolean =>
  value === FILTERED ||
  /^(?:none|null|nil|undefined|true|false|\?)\.?$/i.test(value) ||
  // The name of a parameter in SQL, and not a password such as :s3cretPass.
  /^(?::[a-z_]+|%[\w.]|\{(?:\d{1,2}|[A-Za-z_.]+)\}|\$\d{1,2})$/.test(value) ||
  (/^\d+$/.test(value) && /(?:tokens|counts)$/i.test(key));

// The index of the quote that ends the string. The quote has the same count of backslashes as the
// quote at the start, and a quote in the string has more. A quote with fewer ends the string around
// this one. A string with no end goes to the end of the text.
const stringEnd = (source: Source, start: number, quote: Quote): number =>
  findQuote(source, start, quote, false);
// The same, but '' ends the string too: it is often the end of one string and the start of the next.
const nextQuote = (source: Source, start: number, quote: Quote): number =>
  findQuote(source, start, quote, true);

function findQuote(source: Source, start: number, quote: Quote, twoEnd: boolean): number {
  if (source.over) return source.length;
  const { text, length } = source;
  let index = start;
  let end = length;
  while (index < length) {
    let at = index;
    while (at < length && text[at] === "\\") at++;
    const slashes = at - index;
    if (at < length && text[at] === quote.char) {
      // SQL writes a quote in a string two times.
      const isTwo = quote.char === "'" && !quote.slashes && source.at(at + 1) === "'";
      if (isTwo && !slashes && !twoEnd) {
        index = at + 2;
        continue;
      }
      if (slashes % (2 * quote.length) < quote.length) {
        end = at - Math.min(quote.slashes, slashes);
        break;
      }
    }
    index = at + 1;
  }
  source.count(Math.max(end - start, 0));
  return end;
}

// The end of a secret in quotes. In 'it's x', a letter comes after the second quote, so that quote does
// not end the secret. The search for the next quote ends at '', because password='a'b can be there again
// and again.
function valueEnd(source: Source, start: number, quote: Quote): number {
  let end = stringEnd(source, start, quote);
  while (isWord(source.code(end + quote.length)) && source.run(end, isSlash) === quote.slashes) {
    const next = nextQuote(source, end + quote.length, quote);
    const isTwo = quote.char === "'" && !quote.slashes && source.at(next + 1) === "'";
    if (isTwo || next >= source.length) break;
    end = next;
  }
  return end;
}

/** The index after the string that starts at `start` with a quote and the backslashes before it. */
export function quoteEnd(source: Source, start: number): number {
  const quote = quoteAt(source, start);
  if (!quote) return start + 1;
  const first = start + quote.length;
  let end = valueEnd(source, first, quote);
  // \"{"a":"x"}\": the quotes in the value have no backslash.
  if (isIn(source.at(first), "{[")) end = Math.max(end, blockEnd(source, first));
  return Math.min(source.length, end + quote.length);
}

// The index after the object or the list that starts at `start`. A block with no end goes to the end of
// the text.
function blockEnd(source: Source, start: number): number {
  let depth = 0;
  let index = start;
  while (index < source.length) {
    const char = source.at(index);
    if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") {
      depth = Math.max(depth - 1, 0);
      if (!depth) {
        source.count(index - start);
        return index + 1;
      }
    } else if (char === "\\" || isQuote(char)) {
      const quote = quoteAt(source, index);
      if (quote) index = stringEnd(source, index + quote.length, quote) + quote.length;
      else index += source.run(index, isSlash);
      continue;
    }
    index++;
  }
  source.count(source.length - Math.min(start, source.length));
  return source.length;
}

/** Filters the text of an XML element with a strong name: <password>x</password>. */
export function tags(text: string, rules: Rules): string {
  const source = new Source(text);
  const edits = new Edits(text);
  let index = 0;
  for (;;) {
    const found = source.find(index, source.length, (code) => code === 60);
    if (found < 0) break;
    const start = found + 1;
    const nameEnd = start + source.run(start, isTagName);
    const close = nameEnd + source.run(nameEnd, (code) => code !== 60 && code !== 62);
    if (source.over) break;
    if (nameEnd === start || source.at(close) !== ">") {
      index = close;
      continue;
    }
    const from = close + 1;
    const end = from + source.run(from, (code) => code !== 60);
    if (source.over) break;
    index = end;
    const name = text.slice(start, nameEnd);
    const value = text.slice(from, end);
    const isClosed =
      text.startsWith(`</${name}`, end) && /[>\s]/.test(source.at(end + 2 + name.length));
    if (
      isClosed &&
      value &&
      value !== FILTERED &&
      rules.hasStrong(name) &&
      rules.isSecretPair(name, value)
    )
      edits.replace(from, end);
  }
  // The rule did not read the text after this index.
  if (source.over) edits.replace(index, text.length);
  return edits.finish();
}

// The words of a sentence about an option: The --token option is required.
const PROSE =
  /^(?:a|an|and|are|argument|as|at|by|can|cannot|does|flag|for|found|has|if|in|is|must|needs|not|of|on|options?|or|parameter|requires|the|to|value|was|when|will|with|without)?$/;

/** Filters the value of a command option with a sensitive name: --password x. */
export function options(text: string, rules: Rules): string {
  const source = new Source(text);
  const edits = new Edits(text);
  let index = 0;
  for (;;) {
    const found = text.indexOf("--", index);
    if (found < 0) break;
    source.count(found - index);
    const start = found + 2;
    const nameEnd = start + source.run(start, isTagName);
    if (source.over) break;
    index = nameEnd;
    const name = text.slice(start, nameEnd);
    // The character before the option, or its quote.
    const before = source.at(found - 1);
    const quote = before === '"' || before === "'" ? before : "";
    if ((!quote && isName(source.code(found - 1))) || !name || /[.:]$/.test(name)) continue;
    if (/^(?:no|common)$/.test(rules.textRule(name))) continue;
    if (quote && source.at(index) === "=") {
      // '--password=a b'
      const end = stringEnd(source, index + 1, { char: quote, slashes: 0, length: 1 });
      if (source.over) break;
      const value = text.slice(index + 1, end);
      if (value && value !== FILTERED && rules.isSecretPair(name, value))
        edits.replace(index + 1, end);
      index = end;
      continue;
    }
    const from = index + (quote && source.at(index) === quote ? 1 : 0);
    const space = source.run(from, isSpace);
    const at = from + space;
    if (!space || source.at(at) === "-") continue;
    const open = quoteAt(source, at);
    const valueStart = at + (open?.length ?? 0);
    const end = open
      ? stringEnd(source, valueStart, open)
      : at + source.run(at, (code) => !isSpace(code));
    if (source.over) break;
    const word = text.slice(valueStart, end);
    if (
      word &&
      word !== FILTERED &&
      (open || !PROSE.test(word.replace(/[!-/:-@[-`{-~]{1,64}$/, ""))) &&
      rules.isSecretPair(name, word)
    ) {
      edits.replace(valueStart, end);
      index = end;
    }
  }
  // The rule did not read the text after this index.
  if (source.over) edits.replace(index, text.length);
  return edits.finish();
}
