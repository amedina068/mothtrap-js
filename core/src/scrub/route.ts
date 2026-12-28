// The parameters of a route. The transaction of an event is often the template of the route, for
// example "POST /password/reset/{token}". So it tells the name of each part of the path.

import { exactKey } from "./keys";

// The names of a value that is random but opens nothing: the hash of a file, or the name of a page.
const USUAL = /^(?:hash|sha|sha1|sha256|md5|checksum|digest|etag|commit|revision|slug|filename)$/;

/** What the route tells about a part of a path. "usual" tells that a long random value is not a token. */
export type Part = "secret" | "usual" | undefined;

/**
 * The kind of each part of the path, as path.split("/") gives the parts. It is empty when the
 * transaction is not a template of the path. The app can be in a folder of the host, so the template
 * is the end of the path.
 */
export function routeParts(
  transaction: string,
  path: string,
  isSecret: (name: string, before: string, value: string) => boolean,
): Part[] {
  const [, template] = /^[A-Z]*\s*(\/.*)$/s.exec(transaction) ?? [];
  if (!template || !/[{:<]/.test(template)) return [];
  const names = template
    .replace(/^\/+/, "")
    .replace(/(?<!\/)\/+$/, "")
    .split("/");
  const values = path.replace(/(?<!\/)\/+$/, "").split("/");
  const offset = values.length - names.length;
  if (offset < 0) return [];
  const parts: Part[] = [];
  let before = "";
  for (const [index, name] of names.entries()) {
    const value = values[offset + index]!;
    const parameter = nameOf(name);
    if (parameter !== undefined) {
      if (isSecret(parameter, before, value)) parts[offset + index] = "secret";
      else if (USUAL.test(exactKey(parameter))) parts[offset + index] = "usual";
    } else if (name === value) before = name;
    else return [];
  }
  return parts;
}

// The name of a parameter: {token}, {token?} and {post:slug}, {path:path}, :token of Express, and
// <token> and <int:id>.
function nameOf(part: string): string | undefined {
  if (/^\{.*\}$/.test(part)) return part.slice(1, -1).split(/[:?]/)[0];
  if (/^<.*>$/.test(part)) return part.slice(1, -1).split(":").pop();
  return part.startsWith(":") ? part.slice(1).split(/[?(]/)[0] : undefined;
}
