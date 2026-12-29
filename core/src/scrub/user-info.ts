import { FILTERED, spend } from "./work";

/** The work for one "@", as a count of characters. */
const AT_COST = 8;

const matchAt = (pattern: RegExp, text: string, at: number): string => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0] ?? "";
};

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

// A name with a password that a rule filtered, for example ana:[Filtered].
const NAMED = /^(?:[^:/%]|%(?:25)*40)*(?::|%(?:25)*3A)\[Filtered\]$/i;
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
    spend(AT_COST);
    if (end <= at) {
      end = at + 1;
      for (let rest = "@"; rest; end += rest.length) rest = matchAt(REST, word, end);
    }
    // An image has the digest after the "@": nginx:1.25@sha256:...
    const digest = /^sha\d+:/.test(word.slice(at + 1, at + 9));
    const info = digest ? "" : userInfo(before, word.slice(end, end + 300));
    // The other rules can have the password by now. Then the name stays.
    const hidden = NAMED.test(info) ? info : info && FILTERED;
    out += `${before.slice(0, before.length - info.length)}${hidden}@`;
    done = info ? end : at + 1;
  }
  return out + word.slice(done);
}
