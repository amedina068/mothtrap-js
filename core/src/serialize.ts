// The serializer budget of PROTOCOL.md, section 9. It cuts a value before the
// SDK encodes it: depth 5, 1,024 characters for each string, 100 keys for each
// object or list, and a maximum count of values for each call.

const MAX_DEPTH = 5;
const MAX_STRING = 1024;
const MAX_KEYS = 100;
const MAX_NODES = 5000;

/** The words of the server PII rule 3. A key that contains one is sensitive. */
const SENSITIVE =
  /passw(or)?d|pwd|secret|token|api_?key|access_key|auth|credentials|cookie|session|csrf|xsrf|private_key|credit_card|card_number|cvv|ssn/;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE.test(key.toLowerCase().replace(/[- ]/g, "_"));
}

export function cutString(value: string, max: number = MAX_STRING): string {
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

interface State {
  nodes: number;
  seen: WeakSet<object>;
  scrub: boolean;
}

function walk(value: unknown, depth: number, state: State): unknown {
  switch (typeof value) {
    case "string":
      return cutString(value);
    case "number":
      return Number.isFinite(value) ? value : String(value);
    case "boolean":
      return value;
    case "bigint":
    case "symbol":
      return String(value);
    case "function":
      return `[Function ${(value as { name?: string }).name || "anonymous"}]`;
    case "undefined":
      return undefined;
  }
  if (value === null) return null;
  const object = value as object;
  if (++state.nodes > MAX_NODES || depth >= MAX_DEPTH) return "[Truncated]";
  if (state.seen.has(object)) return "[Circular]";
  if (object instanceof Date)
    return Number.isNaN(object.getTime()) ? "Invalid Date" : object.toISOString();
  if (object instanceof Error)
    return { name: object.name, message: cutString(String(object.message)) };
  // The DOM types come from globalThis, so this file compiles with no DOM lib.
  const dom = globalThis as { Node?: new () => object; Window?: new () => object };
  if (dom.Node && object instanceof dom.Node)
    return `[${(object as { nodeName: string }).nodeName}]`;
  if (dom.Window && object instanceof dom.Window) return "[Window]";
  state.seen.add(object);
  try {
    if (Array.isArray(object)) {
      return object.slice(0, MAX_KEYS).map((item) => {
        const next = walk(item, depth + 1, state);
        return next === undefined ? null : next;
      });
    }
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const key in object) {
      if (!Object.hasOwn(object, key)) continue;
      if (count++ >= MAX_KEYS) break;
      if (state.scrub && isSensitiveKey(key)) {
        out[key] = "[Filtered]";
        continue;
      }
      let child: unknown;
      try {
        child = (object as Record<string, unknown>)[key];
      } catch {
        child = "[Unreadable]";
      }
      const next = walk(child, depth + 1, state);
      if (next !== undefined) out[cutString(key, 256)] = next;
    }
    return out;
  } finally {
    state.seen.delete(object);
  }
}

/** Returns a copy of the value that fits the budget. Never throws. */
export function normalize(value: unknown, scrub: boolean = true): unknown {
  try {
    return walk(value, 0, { nodes: 0, seen: new WeakSet(), scrub });
  } catch {
    return "[Unserializable]";
  }
}

/** Normalizes each value of a map. The map itself counts as depth 0. */
export function normalizeMap(
  value: Record<string, unknown> | undefined,
  scrub: boolean = true,
): Record<string, unknown> | undefined {
  if (!value) return undefined;
  const out = normalize(value, scrub);
  return out && typeof out === "object" && !Array.isArray(out) && Object.keys(out).length > 0
    ? (out as Record<string, unknown>)
    : undefined;
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
