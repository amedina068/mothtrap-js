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

/** The words of the server PII rule 3. A key that contains one is sensitive. */
const SENSITIVE =
  /passw(or)?d|pwd|secret|token|api_?key|access_key|auth|credentials|cookie|session|csrf|xsrf|private_key|credit_card|card_number|cvv|ssn/;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE.test(key.toLowerCase().replace(/[- ]/g, "_"));
}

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

function walk(value: unknown, depth: number, state: State): unknown {
  if (--state.nodes < 0 || state.chars < 0) return "[Truncated]";
  switch (typeof value) {
    case "string": {
      const text = cutString(value);
      state.chars -= text.length;
      return text;
    }
    case "number":
      return Number.isFinite(value) ? value : String(value);
    case "boolean":
      return value;
    case "bigint":
    case "symbol":
      return cutString(String(value));
    case "function":
      return `[Function ${(value as { name?: string }).name || "anonymous"}]`;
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
    return { name: object.name, message: cutString(String(object.message)) };
  // for...in makes a list of all the indexes first: 2 seconds for 10 MB.
  if (object instanceof ArrayBuffer || ArrayBuffer.isView(object))
    return `[${object.constructor.name} ${object.byteLength}]`;
  // The DOM types come from globalThis, so this file compiles with no DOM lib.
  const dom = globalThis as { Node?: new () => object; Window?: new () => object };
  if (dom.Node && object instanceof dom.Node)
    return `[${(object as { nodeName: string }).nodeName}]`;
  if (dom.Window && object instanceof dom.Window) return "[Window]";
  state.seen.add(object);
  try {
    if (Array.isArray(object)) {
      const list: unknown[] = [];
      for (const item of object.slice(0, MAX_KEYS)) {
        list.push(walk(item, depth + 1, state) ?? null);
        if (state.nodes < 0 || state.chars < 0) break;
      }
      return list;
    }
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const key in object) {
      if (!Object.hasOwn(object, key)) continue;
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
          state.quiet && Object.getOwnPropertyDescriptor(object, key)?.get
            ? "[Getter]"
            : (object as Record<string, unknown>)[key];
      } catch {
        child = "[Unreadable]";
      }
      const next = walk(child, depth + 1, state);
      if (next !== undefined) out[name] = next;
    }
    return out;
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
