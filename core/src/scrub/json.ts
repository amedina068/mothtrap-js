// The key rules for JSON text. The text can have no end, because it is cut.

import * as fields from "./fields";
import { Facts, isCode, MAX_PARENT } from "./keys";
import type { Rules } from "./rules";
import { Edits, FILTERED, isSpace, isWord, oneOf, parse, Source, spend } from "./work";

/** The JSON strings in JSON strings. Each level can double the backslashes of the levels in it. */
const MAX_STRING_DEPTH = 4;
/** The most parents that `jsonKeys` remembers. */
const MAX_DEPTH = 512;

const MARKS = /* @__PURE__ */ oneOf('"{}[]');
/** The work for the name of a key, as a count of characters. */
const KEY_COST = 4;

/** True for a text that starts as a JSON object, a JSON array or a JSON string. */
export function isJson(text: string): boolean {
  const [start] = /^\s*/.exec(text)!;
  const first = text[start.length];
  // An app that encodes JSON text two times makes a JSON string.
  if (first === '"') {
    const source = new Source(text);
    const next = source.at(skipSpace(source, stringEnd(source, start.length)));
    return !next || next === ":" || next === ",";
  }
  return first === "{" || (first === "[" && !text.startsWith(FILTERED, start.length));
}

/**
 * The index after the JSON at the start of the text. Other text can come after it, for example
 * {"id":5} password="x". There, a quote is not a quote of JSON. The JSON can be many objects, for
 * example one on each line.
 */
export function jsonEnd(source: Source): number {
  let depth = 0;
  let index = 0;
  // The last character that is not white space.
  let before = " ";
  while (index < source.length) {
    const char = source.at(index);
    if (char === '"' || (char === "'" && ":,[{".includes(before))) {
      index = char === '"' ? stringEnd(source, index) : fields.quoteEnd(source, index);
      before = char;
      continue;
    }
    if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") {
      if (depth === 1) {
        const next = source.at(skipSpace(source, index + 1));
        // user[token]=x and "user[token]" are keys.
        const isKey = '"='.includes(source.at(index + 1) || " ");
        if (!isKey && next && !"{[,".includes(next)) {
          source.count(index);
          return index + 1;
        }
      }
      depth = Math.max(depth - 1, 0);
    }
    if (!isSpace(char.charCodeAt(0))) before = char;
    index++;
  }
  source.count(source.length);
  return source.length;
}

/** An object or an array. */
interface Block {
  /** The key that has it. */
  parent: string;
  start: number;
  /** The rules for its keys. */
  rules: Rules;
}

/**
 * Applies the key rules to JSON text. Each "key": value with a sensitive key gets
 * "key": "[Filtered]". The value can end at the end of the text with no closing quote or bracket.
 *
 * `parent` is the key that has the text. An array gives its own key to its items. A string that has
 * JSON text gets the same rules. With `body`, the text is a request body, and each value of a
 * sensitive key changes. `depth` is the number of JSON strings around the text.
 */
export function jsonKeys(
  text: string,
  parent: string,
  body: boolean,
  depth: number,
  rules: Rules,
): string {
  const whole = new Source(text);
  // A body is JSON up to its end, also when it is not correct JSON.
  const source = body ? whole : whole.before(jsonEnd(whole));
  const edits = new Edits(text);
  const outer: Block[] = [];
  let tooDeep = 0;
  let block: Block = { parent, start: 0, rules };
  // The last key. It is the parent of the next object or array.
  let last = parent;
  let states: Set<number> | undefined;
  let isOauth: boolean | undefined;
  let index = 0;
  for (;;) {
    const found = source.find(index, source.length, MARKS);
    if (found < 0) break;
    index = found;
    const char = source.at(index);
    if (char === "{" || char === "[") {
      if (outer.length < MAX_DEPTH) {
        outer.push(block);
        block = { parent: last, start: index, rules: block.rules.under(last) };
      } else tooDeep++;
      index++;
      continue;
    }
    if (char === "}" || char === "]") {
      if (tooDeep) tooDeep--;
      else if (outer.length) {
        block = outer.pop()!;
        last = block.parent;
      }
      index++;
      continue;
    }
    const end = stringEnd(source, index);
    const colon = skipSpace(source, end);
    if (source.over) break;
    const quoted = text.slice(index, end);
    if (source.at(colon) !== ":") {
      const filtered = innerText(quoted, last, depth, block.rules.under(last));
      if (filtered !== undefined) edits.replace(index, end, filtered);
      index = end;
      continue;
    }
    const key = keyText(quoted);
    spend(KEY_COST);
    // "a":="x" is not JSON, and its value is "x".
    const sign = source.at(colon + 1) === "=" ? 1 : 0;
    const start = skipSpace(source, colon + 1 + sign);
    const first = source.at(start);
    let secret = block.rules.rule(key, block.parent);
    if (secret === "no" && !rules.input && isCode(key)) {
      isOauth ??= fields.hasOauth(text);
      if (isOauth) secret = block.rules.ofInput().rule(key, block.parent);
    }
    if (secret === "unclear") {
      states ??= isCode(key) ? objectsWithState(text, source) : undefined;
      const facts = new Facts(key, block.parent, isCode(key) && states!.has(block.start));
      let isSecret = first === "{" ? facts.isSecretObject() : undefined;
      if (isSecret === undefined) {
        const value = text.slice(start, valueEnd(source, start));
        const read = parse(value);
        isSecret =
          read !== undefined
            ? facts.holdsSecret(read)
            : // A list or an object with no end.
              first === "[" || first === "{" || facts.isSecretText(value.replace(/^"+|"+$/g, ""));
      }
      if (source.over) break;
      secret = isSecret ? "yes" : "no";
    }
    if (secret !== "no" && !(secret === "fields" && first === "{")) {
      const stop = keyValueEnd(source, start, sign > 0);
      if (source.over) break;
      const value = text.slice(start, stop);
      // A number of 3 digits under a key such as "code" is the status of an answer.
      const digits = value.replace(/^-+/, "");
      const isStatus = secret === "common" && digits.length <= 3 && /\d/.test(digits);
      const isScalar = !/^["{[]/.test(value);
      const isFiltered = body || !isScalar || !(isStatus || !value || fields.stays(key, value));
      if (isFiltered && !isPlainValue(source, value, stop)) {
        edits.replace(start, stop, `"${FILTERED}"`);
        index = Math.max(stop, start + 1);
        continue;
      }
    }
    // A list in PHP can be an object with the keys 0, 1 and more. No rule needs a long key.
    if (/^\d*$/.test(key)) last = block.parent;
    else last = key.length > MAX_PARENT ? "" : key;
    index = colon + 1;
  }
  // The rules did not read the text after this index.
  if (source.over) edits.replace(index, text.length);
  return edits.finish();
}

// The end of the value of a sensitive key. "a": "token": "x" is not JSON. There, the value is a key.
// In "a": b {"token":"x", the value ends at the second quote of the key.
function keyValueEnd(source: Source, start: number, signed: boolean): number {
  const isString = source.at(start) === '"';
  let end = signed && isString ? fields.quoteEnd(source, start) : valueEnd(source, start);
  while (isString || source.at(end) === '"') {
    const colon = skipSpace(source, isString ? end : end + 1);
    const next = skipSpace(source, colon + 1);
    if (source.at(colon) !== ":" || source.at(next) !== '"') break;
    end = valueEnd(source, next);
  }
  return end;
}

// The start of each object that has the key "state", which can come after "code".
function objectsWithState(text: string, source: Source): Set<number> {
  const objects = new Set<number>();
  const outer: number[] = [];
  let tooDeep = 0;
  let block = 0;
  for (let at = source.find(0, source.length, MARKS); at >= 0; ) {
    const char = source.at(at);
    let next = at + 1;
    if (char === "{" || char === "[") {
      if (outer.length < MAX_DEPTH) {
        outer.push(block);
        block = at;
      } else tooDeep++;
    } else if (char === "}" || char === "]") {
      if (tooDeep) tooDeep--;
      else block = outer.pop() ?? block;
    } else {
      next = stringEnd(source, at);
      if (keyText(text.slice(at, next)) === "state" && source.at(skipSpace(source, next)) === ":")
        objects.add(block);
    }
    at = source.find(next, source.length, MARKS);
  }
  return objects;
}

// True for true, false, null and an empty value, also as a text in quotes. More text after the value
// is not JSON, so the value is then not clear.
function isPlainValue(source: Source, value: string, end: number): boolean {
  const isText = /^".*"$/s.test(value);
  const isPlain = isText
    ? fields.isPlainText(value.slice(1, -1))
    : value !== "" && fields.isPlain(value);
  if (!isPlain) return false;
  const next = source.at(skipSpace(source, end));
  return !next || ",}]".includes(next);
}

// Filters the text in a JSON string that has its own quotes. It returns the new JSON string, or
// undefined when the text does not change. The new string has the short form of each escape, so many
// levels of JSON in JSON make it much longer than the text. Thus the depth and the length have a limit.
function innerText(
  quoted: string,
  parent: string,
  depth: number,
  rules: Rules,
): string | undefined {
  if (!quoted.includes("\\")) return undefined;
  const read = parse(quoted) as string | undefined;
  const inner = read ?? openString(quoted.slice(1));
  if (!inner.includes('"')) return undefined;
  if (depth >= MAX_STRING_DEPTH) return `"${FILTERED}"`;
  const clean = fields.keyValues(inner, parent, depth + 1, rules);
  if (clean === inner) return undefined;
  const json = JSON.stringify(clean);
  if (json.length > 4 * quoted.length + 64) return `"${FILTERED}"`;
  return read === undefined && !isClosed(quoted) ? json.slice(0, -1) : json;
}

// True when the last quote ends the string.
function isClosed(quoted: string): boolean {
  if (quoted.length < 2 || !quoted.endsWith('"')) return false;
  let index = quoted.length - 1;
  while (index && quoted[index - 1] === "\\") index--;
  return (quoted.length - 1 - index) % 2 === 0;
}

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t" };
// Decodes the usual escapes of a string that is not valid, for example because the text is cut.
const openString = (text: string): string =>
  (isClosed(text) ? text.slice(0, -1) : text).replace(
    /\\(?:([\\"/])|([nrt])|u0022)/g,
    (_, char?: string, name?: string) => char ?? (name ? ESCAPES[name]! : '"'),
  );

// The text of a JSON key, from the key with its quotes.
const keyText = (quoted: string): string =>
  (quoted.includes("\\") && (parse(quoted) as string | undefined)) ||
  quoted.replace(/^"+|"+$/g, "");

// The index after the JSON string that starts at `start`. A string with no closing quote ends at the
// end of the text.
function stringEnd(source: Source, start: number): number {
  if (source.over) return source.length;
  const { text } = source;
  let index = start + 1;
  while (index < source.length) {
    const char = text[index];
    index += char === "\\" ? 2 : 1;
    if (char === '"') break;
  }
  const end = Math.min(index, source.length);
  source.count(Math.max(end - start, 0));
  return end;
}

/**
 * The index after the JSON value that starts at `start`. An object or an array ends at its closing
 * bracket. A scalar ends before a comma, a bracket or white space. A value that is not JSON ends at the
 * end of the line at the latest. The "]" of user[token] is a part of it.
 */
export function valueEnd(source: Source, start: number): number {
  const first = source.at(start);
  if (!first) return start;
  if (first === '"') return stringEnd(source, start);
  if (first === "{" || first === "[") {
    let depth = 0;
    let index = start;
    while (index < source.length) {
      const char = source.at(index);
      if (char === '"') {
        index = stringEnd(source, index);
        continue;
      }
      if (char === "{" || char === "[") depth++;
      else if ((char === "}" || char === "]") && !--depth) {
        source.count(index - start);
        return index + 1;
      }
      index++;
    }
    source.count(source.length - start);
    return source.length;
  }
  const word = scalarEnd(source, start, true);
  const next = skipSpace(source, word);
  const after = source.at(next);
  const ends = !after || ',}]"'.includes(after) || source.text.slice(word, next).includes("\n");
  // "password": two words is not JSON.
  return ends || fields.stays("", source.text.slice(start, word))
    ? word
    : scalarEnd(source, start, false);
}

// The index after a value with no quote at its start. With `word`, the value ends at white space, and
// not only at the end of the line. A "'" or a "`" or a \" starts a string that is a part of the value,
// and a quote ends the value.
function scalarEnd(source: Source, start: number, word: boolean): number {
  let index = start;
  let open = 0;
  while (index < source.length) {
    const char = source.at(index);
    const before = index > start ? source.at(index - 1) : "";
    if (char === "[") open++;
    else if (char === "]" && open) open--;
    else if (char === '"') {
      const next = source.at(index + 1);
      // a="b c" is one value.
      if (before === "=" && next && !",}]".includes(next)) {
        index = fields.quoteEnd(source, index);
        continue;
      }
      // a"b is one value, and a "b" is a value and a key.
      if (!before || isSpace(before.charCodeAt(0)) || !isWord(next.charCodeAt(0))) break;
    } else if (",}]\n\r".includes(char)) break;
    else if ("'`\\".includes(char) && (!before || before === "=")) {
      index = fields.quoteEnd(source, index);
      continue;
    } else if (word && isSpace(char.charCodeAt(0))) break;
    index++;
  }
  const end = Math.min(index, source.length);
  source.count(Math.max(end - start, 0));
  return end;
}

const skipSpace = (source: Source, start: number): number => start + source.run(start, isSpace);
