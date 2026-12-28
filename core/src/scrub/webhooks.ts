// The secret part of a webhook URL. A person who knows the URL can send messages. For most
// services the path is the secret, and the host stays. For a Teams workflow and for Google Chat, a
// parameter is the secret.

import { Edits, FILTERED } from "./work";

const HINT = /hook|telegram\.org|\/services\\*\/T[A-Z0-9]/i;

// The part of the URL that stays, in one of the groups. The secret comes after it. In JSON text, a
// "/" can have backslashes before it, and in a query it can be %2F. In the pattern, "@" is the start
// of the host, "~" is one or more slashes, and "^" is the port.
const START = /* @__PURE__ */ new RegExp(
  [
    String.raw`(@hooks\.slack\.com^~(?:services|workflows|triggers)~)`,
    // The path of Slack with no host.
    String.raw`(\/services~)T[A-Z0-9]{7,}~B[A-Z0-9]{7,}~[A-Z0-9]{16}`,
    String.raw`(@discord(?:app)?\.com^~api~(?:v\d+~)?webhooks~)`,
    // The path of Discord with no host.
    String.raw`(\/api~(?:v\d+~)?webhooks~)\d{15,20}~[\w-]{30}`,
    // The limits of the subdomains keep the time linear.
    String.raw`(@hook\.(?:[a-z\d-]{1,63}\.){0,8}(?:make|integromat)\.com^~)`,
    String.raw`(@hooks\.zapier\.com^~hooks~)`,
    String.raw`(\.webhook\.office\.com^~)`,
    String.raw`(@outlook\.office(?:365)?\.com^~webhook~)`,
    // The last group. The method after the token stays.
    String.raw`(@api\.telegram\.org^~(?:file~)?bot)`,
  ]
    .join("|")
    .replaceAll("@", String.raw`(?:\b|%2F)`)
    .replaceAll("~", String.raw`(?:\\*\/|%2F)+`)
    .replaceAll("^", String.raw`(?::\d+)?`),
  "gi",
);
const TELEGRAM = 9;

const QUERY_HOST =
  /(?:\.logic\.azure\.(?:com|us|cn)|\.api\.(?:(?:gov|high)\.)?powerplatform\.(?:com|microsoft\.us|partner\.microsoftonline\.cn)|\.api\.appsplatform\.us|(?:\b|%(?:25)*2F)chat\.googleapis\.com)\b[^\s"'`<>]*/gi;
// In JSON text, "&" can be \u0026. In the query of another URL, it can be %26 or %2526.
const QUERY_SECRET =
  /((?:[?&;]|\\u0026|%(?:25)*(?:26|3F))(?:sig|key|token)(?:=|\\u003d|%(?:25)*3D))(?:[\w.~+/=*-]|\\u003d|\\\/|%(?:25)*(?:2B|2D|2E|2F|3D|5F|7E))+/gi;

// The end of the path. A mark at the end is a part of the sentence.
const PATH = /(?:[^\\"'`<>?#&,;()[\]{}|\s\p{Cc}]|\\+(?=\/))+/uy;
const ONE_PART = /(?:(?!%2F)[^\\/"'`<>?#&,;()[\]{}|\s\p{Cc}])+/iuy;

export function webhooks(text: string): string {
  let out = HINT.test(text) ? paths(text) : text;
  out = out.replace(QUERY_HOST, (url) => url.replace(QUERY_SECRET, `$1${FILTERED}`));
  return out;
}

function paths(text: string): string {
  const edits = new Edits(text);
  START.lastIndex = 0;
  for (let found = START.exec(text); found; found = START.exec(text)) {
    const start = found.index + found.slice(1).find((group) => group !== undefined)!.length;
    const path = found[TELEGRAM] ? ONE_PART : PATH;
    path.lastIndex = start;
    let end = start + (path.exec(text)?.[0].length ?? 0);
    while (end > start && ".:!".includes(text.charAt(end - 1))) end--;
    // An index at the start of this match finds it again and again.
    START.lastIndex = Math.max(end, start);
    if (end > start) edits.replace(start, end);
  }
  return edits.finish();
}
