// The serializer budget of PROTOCOL.md, section 9. It cuts a value before the
// SDK encodes it: depth 5, 1,024 characters for each string, 100 keys for each
// object or list, and a maximum count of values and characters for each call.

import { BROWSER, runtime } from "./runtime";
import { exactKey } from "./scrub/keys";
import { Rules } from "./scrub/rules";

const MAX_DEPTH = 5;
const MAX_STRING = 1024;
const MAX_NAME = 256;
const MAX_KEYS = 100;
const MAX_NODES = 5000;
const MAX_CHARS = 256 * 1024;
// The characters of one breadcrumb. It runs on the path of the app, for each console call.
const MAX_QUIET_CHARS = 16 * 1024;
// The characters of one text that the rules of the Node build read.
const MAX_READ = 8 * MAX_STRING;

const FILTERED = "[Filtered]";
// The rule of the browser build for the keys. The Node build has all the rules of the server, in the
// folder scrub. This rule must be small.
//
// The words of the server PII rule 3, and more. A key that contains one is
// sensitive. A short word is also in normal words, for example "compass", so the
// key must end with it. "ssn" and "dsn" are in "classname" and "kidsname". There a
// vowel follows, so they are sensitive at the start of a part, or with no vowel.
const SENSITIVE =
  /pass_?(w(or)?d|phrase|code)|pwd|secret|token|(api|access|private|encryption|license)_?key|auth|bearer|jwt|contrase|credential|cookie|sess(ion|id)|[cx]srf|credit_?card|c(ard|c)_?number|cv[cv]|[ds]sn(url|enc|id|[^aeiou]|$)|signature|(access|otp|security|verification|recovery)_?code|(^|[^a-z])([ds]sn|(o_?tp|p_?in|s_?id|sig)([^a-z]|$)|(db)?pass$)|^clave$/m;

// Usual words that contain a sensitive word. The other part of the key can still
// be sensitive, for example in authorsecret. A short secret word is sensitive only
// at a gap, so author with one after it is not a usual word, for example authorspin.
const USUAL =
  /author(?!i[sz]|.{0,6}(otp|pin|sid|sig|pass|clave))|(token|session)s?_?(count|limit|lifetime|minutes|seconds)(?=]|$)|boarding_pass$/gm;

// The last part of a parameter of a URL, for example "code" of "coupon[code]".
const COMMON = /^(code|key)$/m;

// The words of a key, in two lines. The two lines have userPin and user-pin as
// user_pin. Only the first line splits an acronym from the next word, so DBPass
// is db_pass there. The second line keeps the plural of an acronym, for example
// SSNs. A key is sensitive when one of its lines is sensitive.
export const words = (key: string): string =>
  [/[a-z\d](?=[A-Z])|[A-Z](?=[A-Z][a-z])/g, /[a-z](?=[A-Z])/g]
    .map((end) => key.replace(end, "$&_").replace(/[- ]/g, "_").toLowerCase())
    .join("\n");

/**
 * True when the value of a key must not go out. In a parameter of a URL, "code" is a login code and
 * "key" is an API key. In an object, they are the code of an error and the key of a list. In Node,
 * the rule has the rules of the server for the full value.
 */
export interface KeyRule {
  (key: string, param?: boolean): boolean;
  rules?: Rules;
}

// A name with no upper case and no separator.
export const squash = (name: unknown): string => safeText(name).toLowerCase().replace(/[-_ ]/g, "");

// An option as a list. A JavaScript app can give one value.
export const listOf = <T>(option: T | T[] | null | undefined): T[] =>
  ([] as T[]).concat(option ?? []);

// The rule for scrub: false.
export const sendAll: KeyRule = () => false;

// The rule for the keys. The option scrubAllow gives the names that it does not filter.
export function browserRule(allow?: string[]): KeyRule {
  const allowed = listOf(allow).map(squash);
  return (key, param) => {
    const name = words(key);
    if (allowed.includes(squash(key))) return false;
    return (param && COMMON.test(name)) || SENSITIVE.test(name.replace(USUAL, "*"));
  };
}

function nodeRule(allow?: string[]): KeyRule {
  const rules = new Rules(listOf(allow).map((name) => exactKey(safeText(name))));
  const rule: KeyRule = (key, param) => (param ? rules.ofInput() : rules).textRule(key) !== "no";
  rule.rules = rules;
  return rule;
}

export const keyRule: (allow?: string[]) => KeyRule = BROWSER ? browserRule : nodeRule;

export const defaultRule: KeyRule = /* @__PURE__ */ keyRule();

export const isSensitiveKey = (key: string): boolean => defaultRule(key);

// The start of the text. The cut does not divide a character of two parts, for example an emoji.
export const cut = (value: string, max: number): string =>
  value.slice(0, /[\udc00-\udfff]/.test(value[max]!) ? max - 1 : max);

export function cutString(value: string, max: number = MAX_STRING): string {
  return value.length > max ? `${cut(value, max - 3)}...` : value;
}

// String(value), but it never throws, for example for Object.create(null).
export function safeText(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "[No text]";
  }
}

// The URL with no user info, no query string and no fragment. They can hold tokens.
export function bareUrl(raw: string): string {
  return (raw.split(/[?#]/)[0] as string).replace(/^([a-z][\w+.-]*:)?\/\/[^/\\]*@/i, "$1//");
}

// True for a text that starts as a URL or as a path.
export const isUrl = (text: string): boolean => /^([a-z][\w+.-]*:\/)?\//i.test(text);

// The class of a native object, for example "Map". An object of the app gives "Object".
export const tagOf = (value: unknown): string => Object.prototype.toString.call(value).slice(8, -1);

/**
 * An event or a response of the browser as text: its class, type, message,
 * status and URL. These fields are not its own fields, so a walk finds nothing.
 */
function nativeText(object: object, tag: string): string {
  const { type, message, status, target } = object as Record<string, any>;
  const urls = [object, target].flatMap((at) => [at?.url, at?.responseURL, at?.src, at?.href]);
  const url = urls.find((part) => part && typeof part === "string");
  // The type of a response tells only how the browser got it.
  const kind = tag.endsWith("Event") && type;
  return [tag, kind, message, status ?? target?.status, url && bareUrl(url)]
    .filter(Boolean)
    .join(" ");
}

interface State {
  /** The count of values that the walk can still read. */
  nodes: number;
  /** The count of characters that the walk can still keep. */
  chars: number;
  seen: WeakSet<object>;
  rule: KeyRule;
  quiet: Quiet;
  /** The words of a key that does not go out. */
  skip?: RegExp | undefined;
  /** In Node, a text is longer than its limit. The rules must read it before the cut. */
  long?: boolean;
}

/**
 * True: do not run the accessors of the app. "auto" is for the data that the SDK
 * reads by itself: in Node, it also does not run a Proxy of the app.
 */
type Quiet = boolean | "auto";

// The first property with this name in the prototype chain. No getter runs.
export function property(object: unknown, key: PropertyKey): PropertyDescriptor | undefined {
  for (let at = object; at; at = Object.getPrototypeOf(at)) {
    const found = Object.getOwnPropertyDescriptor(at, key);
    if (found) return found;
  }
  return undefined;
}

// True when the value or one of its prototypes is a Proxy. Only Node can tell it.
export function hasProxy(value: unknown): boolean {
  for (let at = value; at; at = Object.getPrototypeOf(at)) if (runtime.isProxy(at)) return true;
  return false;
}

// The name and the message of an error, or undefined for another value.
export function errorText(value: unknown, quiet?: Quiet): [string, string] | undefined {
  const auto = !BROWSER && quiet === "auto";
  if ((auto && hasProxy(value)) || !(value instanceof Error)) return undefined;
  // The name of a DOMException is a getter of the runtime, not of the app.
  if (
    !auto ||
    value instanceof (globalThis as unknown as { DOMException: ErrorConstructor }).DOMException
  )
    return [String(value.name), String(value.message)];
  const part = (key: string, none: string) => {
    const found = property(value, key);
    return safeText(found?.get ? none : found?.value);
  };
  return [part("name", "Error"), part("message", "[Getter]")];
}

// The fields that Vue puts on its objects.
interface VueFields {
  __v_raw?: unknown;
  __v_isRef?: boolean;
  _value?: unknown;
  __isVue?: boolean;
}

// The same fields, but only from data of the object itself. A class of the app can
// have a getter with one of these names.
const ownVueFields = (value: unknown): VueFields =>
  Object.fromEntries(
    ["__v_raw", "__v_isRef", "_value", "__isVue"].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(value, key)?.value,
    ]),
  );

// A value that throws when the SDK reads it, for example a Proxy, does not lose the others.
function walk(value: unknown, depth: number, state: State): unknown {
  try {
    return read(value, depth, state);
  } catch {
    return "[Unreadable]";
  }
}

// The text, cut to its limit. It counts in the budget of the characters.
function take(value: string, state: State): string {
  let text = cutString(value);
  state.chars -= text.length;
  if (!BROWSER && text !== value && state.rule.rules) {
    state.long = true;
    // The rest of a long text does not go out, so a scrub of it only takes time.
    text = value.slice(0, MAX_READ);
  }
  return text;
}

// The copy with each text and each name cut to its limit.
function cutAll(value: unknown): unknown {
  if (typeof value === "string") return cutString(value);
  if (Array.isArray(value)) return value.map(cutAll);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [cutString(key, MAX_NAME), cutAll(item)]),
  );
}

function read(value: unknown, depth: number, state: State): unknown {
  if (--state.nodes < 0 || state.chars < 0) return "[Truncated]";
  const auto = !BROWSER && state.quiet === "auto";
  if (auto && /^[fo]/.test(typeof value) && hasProxy(value)) return "[Proxy]";
  switch (typeof value) {
    case "string":
      return take(value, state);
    case "number":
      // JSON has no NaN and no Infinity.
      return Number.isFinite(value) ? value : take(String(value), state);
    case "boolean":
      return value;
    case "bigint":
    case "symbol":
      return take(String(value), state);
    case "function":
      return `[Function ${take((auto ? property(value, "name")?.value : (value as { name?: string }).name) || "anonymous", state)}]`;
    case "undefined":
      return undefined;
  }
  if (value === null) return null;
  // Vue records each field that a render reads from a reactive object. Read
  // the plain object behind it, so that a log line never renders again.
  const fields = auto ? ownVueFields(value) : (value as VueFields);
  if (fields.__v_raw) return walk(fields.__v_raw, depth, state);
  if (fields.__v_isRef) return walk(fields._value, depth, state);
  if (fields.__isVue) return "[Vue component]";
  const object = value as object;
  if (depth >= MAX_DEPTH) return "[Truncated]";
  if (state.seen.has(object)) return "[Circular]";
  if (object instanceof Date) return object.toJSON() ?? "Invalid Date";
  const error = errorText(object, state.quiet);
  if (error) return { name: take(error[0], state), message: take(error[1], state) };
  // Object.keys makes a list of all the indexes first: 2 seconds for 10 MB.
  if (object instanceof ArrayBuffer || ArrayBuffer.isView(object))
    return `[${object.constructor.name} ${object.byteLength}]`;
  // The DOM types come from globalThis, so this file compiles with no DOM lib.
  const { Node } = globalThis as { Node?: new () => object };
  if (Node && object instanceof Node) return `[${(object as { nodeName: string }).nodeName}]`;
  const tag = auto && property(object, Symbol.toStringTag)?.get ? "Object" : tagOf(object);
  if (tag === "Window") return "[Window]";
  if (/Event$|^(Response|XMLHttpRequest)$/.test(tag)) return take(nativeText(object, tag), state);
  if (tag === "URL") return take(bareUrl(String(object)), state);
  let source = object;
  if (/^(Map|Set|Headers|FormData|URLSearchParams)$/.test(tag)) {
    const entries: [string, unknown][] = [];
    // A collection can be very large, so stop at the limit.
    for (let [key, item] of (object as Map<string, any>).entries()) {
      if (tag === "Headers" && isUrl(item)) item = bareUrl(item);
      // In a query, "code" is a login code.
      if (!BROWSER && tag === "URLSearchParams")
        item = state.rule.rules?.ofInput().entry(key, String(item).slice(0, MAX_READ)) ?? item;
      if (entries.push([key, item]) >= MAX_KEYS) break;
    }
    source = tag === "Set" ? entries.map(([item]) => item) : Object.fromEntries(entries);
  }
  state.seen.add(object);
  try {
    if (Array.isArray(source)) {
      const list: unknown[] = [];
      for (const item of source.slice(0, MAX_KEYS)) {
        list.push(walk(item, depth + 1, state) ?? null);
        if (state.nodes < 0 || state.chars < 0) break;
      }
      return list;
    }
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const key of Object.keys(source)) {
      if (count++ >= MAX_KEYS || state.nodes < 0 || state.chars < 0) break;
      let name = cutString(key, MAX_NAME);
      state.chars -= name.length;
      if (!BROWSER && name !== key && state.rule.rules) {
        state.long = true;
        name = key.slice(0, MAX_READ);
      }
      if (state.skip?.test(words(key))) continue;
      // In Node, the rules read the copy.
      if ((BROWSER || !state.rule.rules) && state.rule(key, tag === "URLSearchParams")) {
        out[name] = FILTERED;
        continue;
      }
      let child: unknown;
      try {
        child =
          state.quiet && Object.getOwnPropertyDescriptor(source, key)?.get
            ? "[Getter]"
            : (source as Record<string, unknown>)[key];
      } catch {
        child = "[Unreadable]";
      }
      const next = walk(child, depth + 1, state);
      if (next !== undefined) out[name] = next;
    }
    // A native object with no fields of its own, for example a File or a Promise.
    return count || tag === "Object" ? out : `[${tag}]`;
  } finally {
    state.seen.delete(object);
  }
}

type Limits = [
  quiet?: Quiet,
  skip?: RegExp,
  chars?: number,
  /** Only for Node: applies the rules of one place of the event to the copy. */
  clean?: (rules: Rules, copy: any) => unknown,
];

/**
 * Returns a copy of the value that fits the budget. Never throws. A breadcrumb
 * is quiet: it has a smaller budget, and it runs no accessor of the app. In Node,
 * the texts of the copy have no secret.
 */
export function normalize(
  value: unknown,
  rule: KeyRule = defaultRule,
  ...[quiet = false, skip, chars = quiet ? MAX_QUIET_CHARS : MAX_CHARS, clean]: Limits
): unknown {
  const seen = new WeakSet<object>();
  const state: State = { nodes: MAX_NODES, chars, seen, rule, quiet, skip };
  const copy = walk(value, 0, state);
  const { rules } = rule;
  if (BROWSER || !rules) return copy;
  const safe = clean ? clean(rules, copy) : rules.deep(copy);
  return state.long ? cutAll(safe) : safe;
}

// A value as text, after the budget and the rules for the keys.
export function textOf(value: unknown, rule?: KeyRule, ...limits: Limits): string {
  try {
    const normal = typeof value === "string" ? value : normalize(value, rule, ...limits);
    return typeof normal === "string" ? normal : String(JSON.stringify(normal));
  } catch {
    return "[Unserializable]";
  }
}

// The value of one key, for example of a parameter of a URL, after the rule for its key.
export function scrubbed<T>(rule: KeyRule, key: string, value: T, param?: boolean): T | string {
  if (BROWSER || !rule.rules) return rule(key, param) ? FILTERED : value;
  const clean = (rules: Rules, copy: unknown) =>
    (param ? rules.ofInput() : rules).entry(key, copy) as T;
  // The caller cuts a text.
  return typeof value === "string"
    ? clean(rule.rules, value.slice(0, MAX_READ))
    : (normalize(value, rule, false, undefined, undefined, clean) as T);
}

// Normalizes each value of a map. The map itself counts as depth 0.
export function normalizeMap(
  value: object | undefined,
  rule?: KeyRule,
  ...limits: Limits
): Record<string, unknown> | undefined {
  if (!value) return undefined;
  const out = normalize(value, rule, ...limits);
  return out && typeof out === "object" && !Array.isArray(out) && Object.keys(out).length > 0
    ? (out as Record<string, unknown>)
    : undefined;
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
