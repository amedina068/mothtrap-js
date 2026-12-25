import { defaultRule, type KeyRule, sendAll } from "./serialize";

// The value rules. Only the Node build has them. The browser build has a size
// limit, so there only the server applies these rules.

// Tokens with a known start, a private key, a Bearer or Basic value and the password of a URL.
const SECRETS =
  /-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*|:\\*\/\\*\/[^\s/:@]*:[^\s/@]+@|\b[Bb]earer\s+(?=[\w.~+/=|-]*[\d.~+/=|_-])[\w.~+/=|-]{8,}|\b[Bb]asic\s+(?=[\w+/-]*(\d|[+/=]|[a-z][A-Z]))[\w+/-]{8,}=*|\b(((mt|rb)[sp]|[sr]k_(live|test)|whsec|gh[pousr]|github_pat)_|xox[a-z]-|sk-|AIza|eyJ)[\w.+/=-]{16,}|\bA[KS]IA[A-Z0-9]{16}/g;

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

// The digits of a card number, or a UUID. About 1 of 500 UUIDs has digits that pass the check.
// A number that starts with 20 is a date.
const CARDS =
  /(\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b)|\b(?!2[ -]?0)[2-9](?:[ -]?\d){12,18}\b/gi;

// The text with [Filtered] in the place of each secret, each card number and the value of each sensitive key.
// The digits of an id or of a phone number can pass the check of a card number, so a caller can turn it off.
export function hideSecrets(text: string, rule: KeyRule = defaultRule, cards = true): string {
  const plain = hideFields(text.replace(SECRETS, "[Filtered]"), rule);
  if (!cards) return plain;
  return plain.replace(CARDS, (run, uuid?: string) => {
    if (uuid) return run;
    // The Luhn check.
    let sum = 0;
    [...run.replace(/\D/g, "")].reverse().forEach((digit, index) => {
      const value = Number(digit) * ((index % 2) + 1);
      sum += value > 9 ? value - 9 : value;
    });
    return sum % 10 ? run : "[Filtered]";
  });
}

// The characters that cleanText reads.
export const MAX_CLEAN = 16_384;

// The text of an error or of a message, before its cut to 8,192 characters.
export const cleanText = (text: string, rule?: KeyRule): string =>
  rule === sendAll ? text : hideSecrets(text.slice(0, MAX_CLEAN), rule);
