// The serializer budget of PROTOCOL.md, section 9. It cuts a value before the
// SDK encodes it: depth 5, 1,024 characters for each string, 100 keys for each
// object or list, and a maximum count of values and characters for each call.

import { BROWSER, runtime } from "./runtime";
import { hideSecrets } from "./secrets";

const MAX_DEPTH = 5;
const MAX_STRING = 1024;
const MAX_KEYS = 100;
const MAX_NODES = 5000;
const MAX_CHARS = 256 * 1024;
/** The characters of one breadcrumb. It runs on the path of the app, for each console call. */
const MAX_QUIET_CHARS = 16 * 1024;

const FILTERED = "[Filtered]";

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

// More usual words. The browser has no space for them. An "s" that starts a secret
// word is not a plural, for example in possessionsecret.
const MORE_USUAL =
  /(authentic(ity)?(?!a)|possession(s(?!e|i[dg]|sn))?|secretar(y|ies|iats?|ias?|ios?)(?![a-z])|(?<![a-z])assess(?=id(?![a-z])))(?!.{0,4}clave)/gm;

// The last part of a parameter of a URL, for example "code" of "coupon[code]".
const COMMON = BROWSER ? /^(code|key)$/m : /(^|[.[\]])(code|key)]?$/m;
// The same words with a usual parent, for example "country[code]".
const USUAL_PARENT =
  /((countr|currenc)(y|ies)|postal|zip|errors?|status|exception)[.[]code]?$|(sort|cache)[.[]key]?$/m;

// The words of a key, in two lines. The two lines have userPin and user-pin as
// user_pin. Only the first line splits an acronym from the next word, so DBPass
// is db_pass there. The second line keeps the plural of an acronym, for example
// SSNs. A key is sensitive when one of its lines is sensitive.
export const words = (key: string): string =>
  [/[a-z\d](?=[A-Z])|[A-Z](?=[A-Z][a-z])/g, /[a-z](?=[A-Z])/g]
    .map((end) => key.replace(end, "$&_").replace(/[- ]/g, "_").toLowerCase())
    .join("\n");

/**
 * What to do with the value of a key: 0 sends it, 1 filters it, 2 sends it with
 * no secret in its texts, and 3 leaves the key out. In a parameter of a URL,
 * "code" is a login code and "key" is an API key. In an object, they are the
 * code of an error and the key of a list. The caller can tell that a key is
 * sensitive. Then only scrubAllow can send it. In Node, the walk also gives the
 * key of the parent object. A list has the key of its own parent.
 */
export type KeyRule = (
  key: string,
  param?: boolean,
  sensitive?: boolean,
  parent?: string,
) => number;

/** A name with no upper case and no separator. */
export const squash = (name: unknown): string => safeText(name).toLowerCase().replace(/[-_ ]/g, "");

/** An option as a list. A JavaScript app can give one value. */
export const listOf = <T>(option: T | T[] | null | undefined): T[] =>
  ([] as T[]).concat(option ?? []);

/** The rule for scrub: false. */
export const sendAll: KeyRule = () => 0;

// The rule for the keys. The option scrubAllow gives the names that it does not filter.
export function keyRule(allow?: string[]): KeyRule {
  const allowed = listOf(allow).map(squash);
  return (key, param, sensitive) => {
    const name = words(key);
    const sure = sensitive || (param && COMMON.test(name) && (BROWSER || !USUAL_PARENT.test(name)));
    if (!sure && !SENSITIVE.test(name)) return 0;
    if (allowed.includes(squash(key))) return 2;
    const rest = (BROWSER ? name : name.replace(MORE_USUAL, "*")).replace(USUAL, "*");
    return sure || SENSITIVE.test(rest) ? 1 : 2;
  };
}

export const defaultRule: KeyRule = keyRule();

export const isSensitiveKey = (key: string): boolean => defaultRule(key) === 1;

/** The start of the text. The cut does not divide a character of two parts, for example an emoji. */
export const cut = (value: string, max: number): string =>
  value.slice(0, /[\udc00-\udfff]/.test(value[max]!) ? max - 1 : max);

export function cutString(value: string, max: number = MAX_STRING): string {
  return value.length > max ? `${cut(value, max - 3)}...` : value;
}

/** String(value), but it never throws, for example for Object.create(null). */
export function safeText(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "[No text]";
  }
}

/** The URL with no user info, no query string and no fragment. They can hold tokens. */
export function bareUrl(raw: string): string {
  return (raw.split(/[?#]/)[0] as string).replace(/^([a-z][\w+.-]*:)?\/\/[^/\\]*@/i, "$1//");
}

/** True for a text that starts as a URL or as a path. */
export const isUrl = (text: string): boolean => /^([a-z][\w+.-]*:\/)?\//i.test(text);

/** The class of a native object, for example "Map". An object of the app gives "Object". */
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
  /** True: replace the secrets in the texts. See secrets.ts. */
  guard?: boolean;
  /** The key of the object that the walk reads. Only Node uses it. */
  parent?: string | undefined;
  quiet: Quiet;
}

/**
 * True: do not run the accessors of the app. "auto" is for the data that the SDK
 * reads by itself: in Node, it also does not run a Proxy of the app.
 */
type Quiet = boolean | "auto";

/** The first property with this name in the prototype chain. No getter runs. */
export function property(object: unknown, key: PropertyKey): PropertyDescriptor | undefined {
  for (let at = object; at; at = Object.getPrototypeOf(at)) {
    const found = Object.getOwnPropertyDescriptor(at, key);
    if (found) return found;
  }
  return undefined;
}

/** True when the value or one of its prototypes is a Proxy. Only Node can tell it. */
export function hasProxy(value: unknown): boolean {
  for (let at = value; at; at = Object.getPrototypeOf(at)) if (runtime.isProxy(at)) return true;
  return false;
}

/** The name and the message of an error, or undefined for another value. */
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

/** The fields that Vue puts on its objects. */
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

/** The text, cut to its limit. It counts in the budget of the characters. */
function take(value: string, state: State): string {
  // The rest of a long text does not go out, so a scrub of it only takes time.
  const text = cutString(
    !BROWSER && state.guard ? hideSecrets(value.slice(0, 8 * MAX_STRING), state.rule) : value,
  );
  state.chars -= text.length;
  return text;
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
      if (!Number.isFinite(value)) return take(String(value), state);
      // A card number can be a number.
      return !BROWSER && state.guard && value >= 1e12 && hideSecrets(`${value}`) === FILTERED
        ? FILTERED
        : value;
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
      // A map can have a token as its key.
      const name = cutString(!BROWSER && state.guard ? hideSecrets(key) : key, 256);
      state.chars -= name.length;
      const parent = BROWSER ? undefined : state.parent;
      const verdict = BROWSER
        ? state.rule(key, tag === "URLSearchParams")
        : state.rule(key, tag === "URLSearchParams", false, parent);
      if (verdict === 3) continue;
      if (verdict === 1) {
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
      const guard = !BROWSER && !!state.guard;
      if (!BROWSER) {
        state.guard ||= verdict === 2;
        state.parent = key;
      }
      const next = walk(child, depth + 1, state);
      if (!BROWSER) {
        state.guard = guard;
        state.parent = parent;
      }
      if (next !== undefined) out[name] = next;
    }
    // A native object with no fields of its own, for example a File or a Promise.
    return count || tag === "Object" ? out : `[${tag}]`;
  } finally {
    state.seen.delete(object);
  }
}

/**
 * Returns a copy of the value that fits the budget. Never throws. A breadcrumb
 * is quiet: it has a smaller budget, and it runs no accessor of the app. With
 * guard, the texts have no secret.
 */
export function normalize(
  value: unknown,
  rule: KeyRule = defaultRule,
  quiet: Quiet = false,
  guard: boolean = false,
  chars: number = quiet ? MAX_QUIET_CHARS : MAX_CHARS,
): unknown {
  const seen = new WeakSet<object>();
  const state: State = { nodes: MAX_NODES, chars, seen, rule, quiet };
  if (!BROWSER) state.guard = guard;
  return walk(value, 0, state);
}

type Limits = [quiet?: Quiet, guard?: boolean, chars?: number];

/** A value as text, after the budget and the rules for the keys. */
export function textOf(value: unknown, rule?: KeyRule, ...limits: Limits): string {
  try {
    const normal = typeof value === "string" ? value : normalize(value, rule, ...limits);
    return typeof normal === "string" ? normal : String(JSON.stringify(normal));
  } catch {
    return "[Unserializable]";
  }
}

/** The value of one key, for example of a parameter of a URL, after the rule for its key. */
export function scrubbed<T>(rule: KeyRule, key: string, value: T, param?: boolean): T | string {
  const verdict = rule(key, param);
  if (verdict === 1) return FILTERED;
  return !BROWSER && verdict === 2 ? (normalize(value, rule, false, true) as T) : value;
}

/** Normalizes each value of a map. The map itself counts as depth 0. */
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
