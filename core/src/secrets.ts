import { defaultRule, type KeyRule, sendAll } from "./serialize";

// The value rules. Only the Node build has them. The browser build has a size
// limit, so there only the server applies these rules.

// Tokens with a known start, a private key, a Bearer or Basic value and the password of a URL.
const SECRETS =
  /-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*|(:\\*\/\\*\/)[^\s/:@]*:[^\s/@]+(?=@)|\b[Bb]earer\s+(?=[\w.~+/=|-]*[\d.~+/=|_-])[\w.~+/=|-]{8,}|\b[Bb]asic\s+(?=[\w+/-]*(\d|[+/=]|[a-z][A-Z]))[\w+/-]{8,}=*|\b(((mt|rb)[sp]|[sr]k_(live|test)|whsec|gh[pousr]|github_pat)_|xox[a-z]-|sk-|AIza|eyJ)[\w.+/=-]{16,}|\bA[KS]IA[A-Z0-9]{16}/g;

// The URL of a webhook with its secret in the query, from its host: a workflow of Power Automate,
// which Microsoft Teams uses, and Google Chat. The server has the same rule.
const WEBHOOK =
  /(?:\.logic\.azure\.(?:com|us|cn)|\.api\.(?:(?:gov|high)\.)?powerplatform\.(?:com|microsoft\.us|partner\.microsoftonline\.cn)|\.api\.appsplatform\.us|(?:\b|%(?:25)*2F)chat\.googleapis\.com)\b[^\s"'`<>]*/gi;
// Its secret parameter. In JSON text, "&" can be \u0026. In the query of another URL, it can be %26
// or %2526.
const WEBHOOK_SECRET =
  /((?:[?&;]|\\u0026|%(?:25)*(?:26|3F))(?:sig|key|token)(?:=|\\u003d|%(?:25)*3D))(?:[\w.~+/=*-]|\\u003d|\\\/|%(?:25)*(?:2B|2D|2E|2F|3D|5F|7E))+/gi;

// A key and its separator: "key": or 'key' => with each count of backslashes, key=, key: and
// (key)=. A text with two colons, or with two equals signs, has no value.
const KEYS =
  /(?:(?<!\\)(\\*["'`])([^"'`\\\r\n]{1,256})\1\s*|(?<![\w.$%~-])([\w.$%~-]+(?:\[[\w.$%~-]*\])*(?: (?:key|code|number|id))?)\)?([ \t]*))(:=|=>|:(?!:)|=(?!=))/gi;

// A value with no quotes. A mark such as a comma is a part of it only before more text.
const BARE =
  /(?:(?:bearer|basic|digest|token|apikey)[ \t]+)?(?:[^\s&,;)\]}>"'`\\]|[,;)\]}>"'`](?=[^\s&,;)\]}>"'`])|\\(?!\\{0,7}["'`nrt])|&(?![\w.%~[\]-]{1,64}=))+/iy;
// The value of a parameter ends before the next parameter and before the fragment.
const PARAMETER = /[^\s&;#"'<>]+/y;
const JSON_BARE = /[^\s,}\]"'`\\]+/y;
// The value of a header is the full line.
const HEADER = /(authorization|cookie|x[-_]api[-_]key)s?$/i;
const LINE = /(?:[^"\r\n]+|"[^"\r\n]*")+/y;
// A value that tells nothing, or the {placeholder} of a template.
const EMPTY = /^((none|null|nil|undefined|true|false)?\.?|\[Filtered\]|\{[\w.]+\})$/i;
// The placeholders of SQL and of a format, only with no quotes.
const PLACEHOLDER = /^(\?|\$\d+|:\w+|%\w)$/;
// The last key of a text, with its separator.
const LAST_KEY = /[\w.$%~[\]-]{1,64}(?: (?:key|code|number|id))?[ \t]*(?::=|=>|[:=])[ \t]*$/i;
// The text between two strings, for example `. Then b=` or `/{b: 'x', c:`.
const NO_VALUE = /^[\s.,;:=!?|>)\]}&]|[\s=:>,([{]$|[=:>][ \t]*\\*["'`]/;
// "password: value" with no quotes is often prose, for example "password: Required". So the key
// must end with a word that has no other use.
const STRONG =
  /(password|passwd|pwd|passphrase|secret|token|(api|access|private|encryption)[-_ ]?key|credential)$/i;

// The end of a string that starts at this index, after its quote. The end has the same count of
// backslashes as the start. A quote inside the string has more of them.
function stringEnd(text: string, from: number, quote: string): number {
  // A run of backslashes with no quote is a match too. Else the search reads it again and again.
  const marks = /\\+["'`]?|["'`]/g;
  marks.lastIndex = from;
  for (let mark = marks.exec(text); mark; mark = marks.exec(text)) {
    const count = mark[0].length - 1;
    const end = marks.lastIndex;
    // Fewer backslashes: the string around this one ends here.
    if (text[end - 1] === quote[quote.length - 1] && count % (2 * quote.length) < quote.length)
      return end - Math.min(quote.length, count + 1);
  }
  return text.length;
}

// The end of an object or of a list that starts at this index.
function blockEnd(text: string, from: number): number {
  const marks = /\\+["'`]?|["'`[\]{}]/g;
  marks.lastIndex = from;
  let depth = 0;
  for (let mark = marks.exec(text); mark; mark = marks.exec(text)) {
    const [found] = mark;
    if (/[[{]/.test(found)) depth++;
    else if (/[\]}]/.test(found)) depth--;
    else if (!found.endsWith("\\"))
      marks.lastIndex = stringEnd(text, marks.lastIndex, found) + found.length;
    if (!depth) return marks.lastIndex;
  }
  return text.length;
}

const matchAt = (pattern: RegExp, text: string, at: number): string => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0] ?? "";
};

type Range = [from: number, to: number, around: string];
// Adds the start, the end and the quote of each secret value. It reads each character a fixed
// number of times. The first search is the search of 0.7.0. It takes the end quote of
// url="/?token=" as the start of a value, and it is false when no text has this form. With
// `again`, the search goes on at a key in such a value.
function findFields(text: string, rule: KeyRule, ranges: Range[], again: boolean): boolean {
  const keys = new RegExp(KEYS);
  let found = false;
  // Before this index, no prose has a secret.
  let clear = 0;
  for (let match = keys.exec(text); match; match = keys.exec(text)) {
    const [, mark, quoted, bare, before, sign] = match;
    const key = (quoted ?? bare)!.replace(/%5B/gi, "[").replace(/%5D/gi, "]");
    const param = sign === "=" && /[?&;]/.test(text[match.index - 1] ?? "");
    if (rule(key, param) !== 1) continue;
    let at = keys.lastIndex;
    const space = matchAt(/\s*/y, text, at).length;
    const quote = matchAt(/\\*["'`]/y, text, at + space);
    if (mark || quote) at += space;
    // In "password= user=bob", the password is empty.
    else if (sign === "=" && !before && space) continue;
    else at += matchAt(/[ \t]*/y, text, at).length;
    at += quote.length;
    const header = !mark && !quote && HEADER.test(key);
    const block = !quote && /[[{]/.test(text[at] ?? "");
    // key: value, or the arrow function key => value.
    const prose = !mark && !quote && (sign === ":" || sign === "=>");
    if (prose) {
      if (sign === "=>" || (at < clear && !block)) continue;
      // A list or an object is a value only when it starts with a text in quotes.
      if (
        block
          ? !/^.\s{0,64}([\w$-]{1,64}: ?)?["'`]/.test(text.slice(at, at + 200))
          : !header && !STRONG.test(key)
      )
        continue;
    }
    let end: number;
    if (quote) end = stringEnd(text, at, quote);
    else if (param) end = at + matchAt(PARAMETER, text, at).length;
    else if (block && !(prose && header)) end = blockEnd(text, at);
    else end = at + matchAt(header ? LINE : mark ? JSON_BARE : BARE, text, at).length;
    const value = text.slice(at, end);
    if (EMPTY.test(value)) continue;
    // In url="/?token=" password="x", the first quote after token is the end of the url.
    if (quote && quote !== mark && /^[\s,;)\]}&"'`\\]/.test(value)) {
      const next = LAST_KEY.exec(value.slice(-128));
      if (next || !/[^\s,;)\]}&]/.test(value)) {
        found = true;
        const key = next ? end - next[0].length : end;
        const start = end + quote.length;
        const stop = stringEnd(text, start, quote);
        // The value stays only if it is a key with no other word, and a complete value follows. A
        // secret can have the form of a key. Then the text up to the next quote is not a value.
        if (
          next &&
          (/\w/.test(text.slice(at, key)) ||
            NO_VALUE.test(text.slice(start, stop)) ||
            !/^[\s,;)\]}&>/"'`\\]?$/.test(
              text[stop + quote.length] ?? (stop < text.length ? "" : "x"),
            ))
        )
          ranges.push([at, end, ""]);
        keys.lastIndex = again ? key : end;
        continue;
      }
    }
    if (
      !quote &&
      (PLACEHOLDER.test(value) || (/(tokens|counts)$/i.test(key) && /^\d+$/.test(value)))
    )
      continue;
    if (prose && !block) {
      const secret = header
        ? /\d|\S{16}/.test(value)
        : value.length >= (/token$/i.test(key) ? 16 : 6) &&
          /\d/.test(value) &&
          /[a-z]/i.test(value);
      if (!secret) {
        if (value.length >= 16) clear = end;
        continue;
      }
    }
    // The text stays JSON.
    ranges.push([at, end, quote ? "" : (mark ?? "")]);
    keys.lastIndex = end;
  }
  return found;
}

// The text with [Filtered] in the place of the value of each sensitive key. The second search only
// removes more, so no secret that 0.7.0 removed goes out.
function hideFields(text: string, rule: KeyRule): string {
  const ranges: Range[] = [];
  if (!/[:=]/.test(text)) return text;
  if (findFields(text, rule, ranges, false)) findFields(text, rule, ranges, true);
  let out = "";
  let done = 0;
  for (const [from, to, around] of ranges.sort((a, b) => a[0] - b[0])) {
    if (from >= done) out += `${text.slice(done, from)}${around}[Filtered]${around}`;
    done = Math.max(done, to);
  }
  return out + text.slice(done);
}

// The user info of a URL: https://TOKEN@host, //name:password@host and name:password@host.com.
// In JSON text, a slash has backslashes. No pattern reads a character more than a fixed number of
// times, because each one stops at the next slash or at the next "@".
//
// After "//" with a ":" before it, the full text up to "@" is user info. With no such ":", the text
// must have a password.
const LINK = /(:\\*)?\/\\*\/([^/?#]+)$/;
// A password with a slash, but not the port of http://host:8080/path@2.
const SLASH = /(:\\*)?(?<!\/)\/\\*\/(?=[^/?#:[]*:(?!\d{1,5}\\*[/,;)\]}]|\\*\/\\*\/).)/;
// The rest of a password that has an "@".
const REST = /[^/?#@]*@|[^/?#:[@]*:(?!\d{1,5}\\*[/,;)\]}]|\\*\/\\*\/)[^@]*@/y;
// The name in name:password@host with no "//". A Windows path is not a password.
const NAME = /(?<![\w.%+~\]-])([\w.%+~\]-]+):(?=[^\\])/g;
// These names are usual before an address, for example mailto:ana@example.com and 10:30@office.
// Then only a port after the host shows that the text is a password.
const NO_NAME = /^(\d+|mailto|e?mail|correo|to|from|cc|bcc|npm|sips?|xmpp|acct)$/i;

// With no "//", the text after the "@" must be a host: db.example.com, an IP address, localhost or
// proxy:8080. The version in workspace:utils@1.0.0 is not a host.
const HOST =
  /^(?:(?:\d{1,3}\.){3}\d{1,3}(?![\w-]|\.[\w-])|\[[\da-f.]*:[\da-f:.]*\]|[\da-f:]*::|(?!v?\d+(?:\.\d+)+(?:\.[a-z]+)?(?![\w.]))(?:(?:localhost|(?:[\w-]+\.)+(?:[a-z]{2,24}|xn--[\w-]+))(?![\w-]|\.[\w-])|(?=[\d.]*[a-z_-])[\w.-]+:\d{1,5}(?!\w)))/i;

// The user info that ends before an "@", or an empty text. `after` is the text after its last "@".
function userInfo(before: string, after: string): string {
  const [, scheme, link = ""] = LINK.exec(before) ?? [];
  if (scheme) return link;
  const host = HOST.test(after);
  const slash = SLASH.exec(before);
  // The "@" of an XPath: //ns:item[@id=1] and //ns:item/@id.
  if (!host && !slash?.[1] && /[[(/]/.test(before.slice(-1))) return "";
  if (link.includes(":")) return link;
  if (slash) return before.slice(slash.index + slash[0].length);
  if (!host) return "";
  // A pattern with "$" for this costs quadratic time.
  const from = before.split(/[/?#]/).pop()!;
  const port = /^[\w.-]+:\d/.test(after);
  for (const name of from.matchAll(NAME))
    if (port || !(NO_NAME.test(name[1]!) || /[,;([{]$/.test(from))) return from.slice(name.index);
  return "";
}

const WORD = /[^\s"'`<>]+/g;

// The text with [Filtered] in the place of the user info of each URL.
export const hideUserInfo = (text: string): string =>
  text.includes("@") ? text.replace(WORD, hideUsers) : text;

function hideUsers(word: string): string {
  let out = "";
  let done = 0;
  // The index after the last "@" of a password that has an "@".
  let end = 0;
  for (let at = word.indexOf("@"); at >= 0; at = word.indexOf("@", done)) {
    const before = word.slice(done, at);
    if (end <= at) {
      end = at + 1;
      for (let rest = "@"; rest; end += rest.length) rest = matchAt(REST, word, end);
    }
    // An image has the digest after the "@": nginx:1.25@sha256:...
    const digest = /^sha\d+:/.test(word.slice(at + 1, at + 9));
    const info = digest ? "" : userInfo(before, word.slice(end, end + 300));
    out += `${before.slice(0, before.length - info.length)}${info && "[Filtered]"}@`;
    done = info ? end : at + 1;
  }
  return out + word.slice(done);
}

// The digits of a card number, or a UUID. About 1 of 500 UUIDs has digits that pass the check.
// A number that starts with 20 is a date.
const CARDS =
  /(\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b)|\b(?!2[ -]?0)[2-9](?:[ -]?\d){12,18}\b/gi;

// The text with [Filtered] in the place of each secret, each card number and the value of each sensitive key.
// The digits of an id or of a phone number can pass the check of a card number, so a caller can
// turn it off.
// A percent-encoded text, for example the URL in a parameter, gets the same rules in a small number of
// levels. When it has a secret, no part of it goes out.
export function hideSecrets(
  text: string,
  rule: KeyRule = defaultRule,
  cards = true,
  levels = 3,
): string {
  const known = text
    .replace(WEBHOOK, (url) => url.replace(WEBHOOK_SECRET, "$1[Filtered]"))
    .replace(SECRETS, "$1[Filtered]");
  // The next rules need the "//" and the "@" of a URL.
  let plain = hideFields(known, rule);
  if (cards) plain = plain.replace(CARDS, hideCard);
  plain = hideUserInfo(plain);
  if (!levels || !plain.includes("%")) return plain;
  return plain.replace(/[^\s"'`<>&=;?#/]+/g, (part) => {
    // An incorrect code must not stop the read of the others, as in decodeURIComponent.
    const read = part.replace(/%([\da-f]{2})/gi, (_, code) =>
      String.fromCharCode(Number.parseInt(code, 16)),
    );
    return read === part || hideSecrets(read, rule, cards, levels - 1) === read
      ? part
      : "[Filtered]";
  });
}

function hideCard(run: string, uuid?: string): string {
  if (uuid) return run;
  // The Luhn check.
  let sum = 0;
  [...run.replace(/\D/g, "")].reverse().forEach((digit, index) => {
    const value = Number(digit) * ((index % 2) + 1);
    sum += value > 9 ? value - 9 : value;
  });
  return sum % 10 ? run : "[Filtered]";
}

// The characters that cleanText reads.
export const MAX_CLEAN = 16_384;

// The text of an error or of a message, before its cut to 8,192 characters.
export const cleanText = (text: string, rule?: KeyRule): string =>
  rule === sendAll ? text : hideSecrets(text.slice(0, MAX_CLEAN), rule);
