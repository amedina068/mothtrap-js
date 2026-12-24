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
// No value starts with these, so the quote before them can be the end of a string.
const NO_VALUE = /^[\s,;)\]}&"'`\\]?$/;
// The next string starts after a key. So the quote before this text is the end of a string.
const NEXT_KEY = /[\s,;)\]}&][^"'`\\]{0,128}[=:][ \t]*\\*["'`]/y;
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

// Tells if a string with this quote is open at an index. The index never goes back, so the
// search reads each character one time. An apostrophe after a letter opens no string.
function openStrings(text: string): (quote: string, at: number) => boolean {
  const marks = /\\+["'`]?|["'`]/g;
  const open: string[] = [];
  let mark = marks.exec(text);
  return (quote, at) => {
    for (; mark && mark.index < at; mark = marks.exec(text)) {
      const before = text[mark.index - 1] ?? "";
      const index = open.indexOf(mark[0]);
      // The end of a string is also the end of the strings in it.
      if (index >= 0) open.length = index;
      else if (
        open.length < 16 &&
        (/[=:([{,]/.test(before) ||
          !(/\w/.test(before) || NO_VALUE.test(text[marks.lastIndex] ?? "")))
      )
        open.push(mark[0]);
    }
    return open.includes(quote);
  };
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

// The text with [Filtered] in the place of the value of each sensitive key. It reads each character a fixed number of times.
function hideFields(text: string, rule: KeyRule): string {
  if (!/[:=]/.test(text)) return text;
  const keys = new RegExp(KEYS);
  let out = "";
  let done = 0;
  const isOpen = openStrings(text);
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
    // In url="/?token=" the quote is the end of the url, and the token is empty.
    if (
      quote &&
      quote !== mark &&
      NO_VALUE.test(text[at + quote.length] ?? "") &&
      (isOpen(quote, at) || (param && matchAt(NEXT_KEY, text, at + quote.length)))
    ) {
      keys.lastIndex = at + quote.length;
      continue;
    }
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
    const around = quote ? "" : (mark ?? "");
    out += `${text.slice(done, at)}${around}[Filtered]${around}`;
    keys.lastIndex = done = end;
  }
  return out + text.slice(done);
}

// The digits of a card number, or a UUID. About 1 of 500 UUIDs has digits that pass the check.
// A number that starts with 20 is a date.
const CARDS =
  /(\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b)|\b(?!2[ -]?0)[2-9](?:[ -]?\d){12,18}\b/gi;

// The text with [Filtered] in the place of each secret, each card number and the value of each sensitive key.
export function hideSecrets(text: string, rule: KeyRule = defaultRule): string {
  const plain = hideFields(text.replace(SECRETS, "[Filtered]"), rule);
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
