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
const JSON_BARE = /[^\s,}\]"'`\\]+/y;
// The value of a header is the full line.
const HEADER = /(authorization|cookie)s?$/i;
const LINE = /(?:[^"\r\n]+|"[^"\r\n]*")+/y;
// A value that tells nothing, or the {placeholder} of a template.
const EMPTY = /^((none|null|nil|undefined|true|false)?\.?|\[Filtered\]|\{[\w.]+\})$/i;
// The name of a file or of a host before the number of a line or of a port.
const PLACE = /\.([cm]?[jt]sx?|vue|php|py|rb|go|rs|java)$|auth|session/i;

// The end of a string that starts at this index, after its quote. The end has the same count of
// backslashes as the start. A quote inside the string has more of them.
function stringEnd(text: string, from: number, quote: string): number {
  const marks = /(\\*)["'`]/g;
  marks.lastIndex = from;
  for (let mark = marks.exec(text); mark; mark = marks.exec(text)) {
    const count = mark[1]!.length;
    const end = marks.lastIndex;
    // Fewer backslashes: the string around this one ends here.
    if (text[end - 1] === quote[quote.length - 1] && count % (2 * quote.length) < quote.length)
      return end - Math.min(quote.length, count + 1);
  }
  return text.length;
}

// The end of an object or of a list that starts at this index.
function blockEnd(text: string, from: number): number {
  const marks = /\\*["'`]|[[\]{}]/g;
  marks.lastIndex = from;
  let depth = 0;
  for (let mark = marks.exec(text); mark; mark = marks.exec(text)) {
    const [found] = mark;
    if (/[[{]/.test(found)) depth++;
    else if (/[\]}]/.test(found)) depth--;
    else marks.lastIndex = stringEnd(text, marks.lastIndex, found) + found.length;
    if (!depth) return marks.lastIndex;
  }
  return text.length;
}

const matchAt = (pattern: RegExp, text: string, at: number): string => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0] ?? "";
};

/** The text with [Filtered] in the place of the value of each sensitive key. It reads each character a fixed number of times. */
function hideFields(text: string, rule: KeyRule): string {
  if (!/[:=]/.test(text)) return text;
  const keys = new RegExp(KEYS);
  let out = "";
  let done = 0;
  for (let match = keys.exec(text); match; match = keys.exec(text)) {
    const [all, mark, quoted, bare, before, sign] = match;
    const key = (quoted ?? bare)!.replace(/%5B/gi, "[").replace(/%5D/gi, "]");
    const previous = text.slice(Math.max(match.index - 12, 0), match.index);
    const param = sign === "=" && /[?&;]$/.test(previous);
    if (rule(key, param) !== 1) continue;
    let at = keys.lastIndex;
    const space = matchAt(/\s*/y, text, at).length;
    const quote = matchAt(/\\*["'`]/y, text, at + space);
    if (!mark && sign === ":") {
      // The class of an error, for example "TokenExpiredError: jwt expired".
      if (/(error|exception|warning)$/i.test(key)) continue;
      // The words of a parser, for example "Unexpected token: }".
      if (/^token$/i.test(key) && /unexpected $/i.test(previous)) continue;
      if (
        /^\d{1,5}(?!\w)/.test(text.slice(at, at + 6)) &&
        (PLACE.test(key) || /\/\/$|@$/.test(previous))
      )
        continue;
    }
    if (mark || quote) at += space;
    // In "password= user=bob", the password is empty.
    else if (sign === "=" && !before && space) continue;
    else at += matchAt(/[ \t]*/y, text, at).length;
    at += quote.length;
    let end: number;
    if (quote) end = stringEnd(text, at, quote);
    else if (!mark && HEADER.test(key)) end = at + matchAt(LINE, text, at).length;
    else if (text.startsWith("[Filtered]", at)) continue;
    else if (/[[{]/.test(text[at] ?? "")) end = blockEnd(text, at);
    else end = at + matchAt(mark ? JSON_BARE : BARE, text, at).length;
    // A fragment comes after the parameters of a URL.
    if (param) end = at + text.slice(at, end).split("#", 1)[0]!.length;
    if (!EMPTY.test(text.slice(at, end))) {
      // The text stays JSON.
      const around = quote ? "" : (mark ?? "");
      out += `${text.slice(done, at)}${around}[Filtered]${around}`;
      done = end;
    }
    keys.lastIndex = Math.max(end, match.index + all.length);
  }
  return out + text.slice(done);
}

// The digits of a card number, or a UUID. About 1 of 500 UUIDs has digits that pass the check.
// A number that starts with 20 is a date.
const CARDS =
  /(\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b)|\b(?!2[ -]?0)[2-9](?:[ -]?\d){12,18}\b/gi;

/** The text with [Filtered] in the place of each secret, each card number and the value of each sensitive key. */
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

/** The characters that cleanText reads. */
export const MAX_CLEAN = 16_384;

/** The text of an error or of a message, before its cut to 8,192 characters. */
export const cleanText = (text: string, rule?: KeyRule): string =>
  rule === sendAll ? text : hideSecrets(text.slice(0, MAX_CLEAN), rule);
