// The serializer budget of PROTOCOL.md, section 9. It cuts a value before the
// SDK encodes it: depth 5, 1,024 characters for each string, 100 keys for each
// object or list, and a maximum count of values and characters for each call.

const MAX_DEPTH = 5;
const MAX_STRING = 1024;
const MAX_KEYS = 100;
const MAX_NODES = 5000;
const MAX_CHARS = 256 * 1024;
/** The characters of one breadcrumb. It runs on the path of the app, for each console call. */
const MAX_QUIET_CHARS = 16 * 1024;

/**
 * The words of the server PII rule 3, and more. A key that contains one is
 * sensitive. A short word is also in normal words, for example "compass", so the
 * key must end with it.
 */
const SENSITIVE =
  /pass_?(w(or)?d|phrase)|pwd|secret|token|(api|access|private|encryption)_?key|auth|credentials|cookie|session|csrf|xsrf|credit_?card|c(ard|c)_?number|cvv|cvc|ssn|signature|(^|[^a-z])(pass|pin|otp)$/;

// userPin and user-pin become user_pin.
export function isSensitiveKey(key: string): boolean {
  const words = key.replace(/([a-z])([A-Z])/g, "$1_$2").replace(/[- ]/g, "_");
  return SENSITIVE.test(words.toLowerCase());
}

/** The same for a parameter of a URL. There, "code" is a login code, and not the code of an error. */
export const isSensitiveParam = (key: string): boolean => key === "code" || isSensitiveKey(key);

export function cutString(value: string, max: number = MAX_STRING): string {
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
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
  scrub: boolean;
  /** True: do not run the accessors of the app. */
  quiet: boolean;
}

/** The fields that Vue puts on its objects. */
interface VueFields {
  __v_raw?: unknown;
  __v_isRef?: boolean;
  _value?: unknown;
  __isVue?: boolean;
}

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
  const text = cutString(value);
  state.chars -= text.length;
  return text;
}

function read(value: unknown, depth: number, state: State): unknown {
  if (--state.nodes < 0 || state.chars < 0) return "[Truncated]";
  switch (typeof value) {
    case "string":
      return take(value, state);
    case "number":
      return Number.isFinite(value) ? value : String(value);
    case "boolean":
      return value;
    case "bigint":
    case "symbol":
      return take(String(value), state);
    case "function":
      return `[Function ${take((value as { name?: string }).name || "anonymous", state)}]`;
    case "undefined":
      return undefined;
  }
  if (value === null) return null;
  // Vue records each field that a render reads from a reactive object. Read
  // the plain object behind it, so that a log line never renders again.
  const { __v_raw, __v_isRef, _value, __isVue } = value as VueFields;
  if (__v_raw) return walk(__v_raw, depth, state);
  if (__v_isRef) return walk(_value, depth, state);
  if (__isVue) return "[Vue component]";
  const object = value as object;
  if (depth >= MAX_DEPTH) return "[Truncated]";
  if (state.seen.has(object)) return "[Circular]";
  if (object instanceof Date)
    return Number.isNaN(object.getTime()) ? "Invalid Date" : object.toISOString();
  if (object instanceof Error)
    return {
      name: take(String(object.name), state),
      message: take(String(object.message), state),
    };
  // Object.keys makes a list of all the indexes first: 2 seconds for 10 MB.
  if (object instanceof ArrayBuffer || ArrayBuffer.isView(object))
    return `[${object.constructor.name} ${object.byteLength}]`;
  // The DOM types come from globalThis, so this file compiles with no DOM lib.
  const { Node } = globalThis as { Node?: new () => object };
  if (Node && object instanceof Node) return `[${(object as { nodeName: string }).nodeName}]`;
  const tag = tagOf(object);
  if (tag === "Window") return "[Window]";
  if (/Event$|^(Response|XMLHttpRequest)$/.test(tag)) return take(nativeText(object, tag), state);
  if (tag === "URL") return take(bareUrl(String(object)), state);
  let source = object;
  if (/^(Map|Set|Headers|FormData|URLSearchParams)$/.test(tag)) {
    const entries: [string, unknown][] = [];
    const query = state.scrub && tag === "URLSearchParams";
    // A collection can be very large, so stop at the limit.
    for (let [key, item] of (object as Map<string, any>).entries()) {
      if (query && isSensitiveParam(key)) item = "[Filtered]";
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
      const name = cutString(key, 256);
      state.chars -= name.length;
      if (state.scrub && isSensitiveKey(key)) {
        out[name] = "[Filtered]";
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

/**
 * Returns a copy of the value that fits the budget. Never throws. A breadcrumb
 * is quiet: it has a smaller budget, and it runs no accessor of the app.
 */
export function normalize(value: unknown, scrub: boolean = true, quiet: boolean = false): unknown {
  try {
    const chars = quiet ? MAX_QUIET_CHARS : MAX_CHARS;
    return walk(value, 0, { nodes: MAX_NODES, chars, seen: new WeakSet(), scrub, quiet });
  } catch {
    return "[Unserializable]";
  }
}

/** Normalizes each value of a map. The map itself counts as depth 0. */
export function normalizeMap(
  value: Record<string, unknown> | undefined,
  scrub: boolean = true,
  quiet?: boolean,
): Record<string, unknown> | undefined {
  if (!value) return undefined;
  const out = normalize(value, scrub, quiet);
  return out && typeof out === "object" && !Array.isArray(out) && Object.keys(out).length > 0
    ? (out as Record<string, unknown>)
    : undefined;
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
