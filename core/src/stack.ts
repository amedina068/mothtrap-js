import { normalize, safeText, tagOf } from "./serialize";
import type { ExceptionValue, Frame, Mechanism } from "./types";

const MAX_FRAMES = 250;
const MAX_CHAIN = 10;

function cut(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

/** Parses "url:line:column" at the end of a location. */
function location(value: string): Frame | undefined {
  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(value.trim());
  if (!match)
    return value && !/^(native|\[native code\]|<anonymous>)$/.test(value) ? undefined : {};
  // No query string and no fragment: they can hold tokens.
  const url = cut(match[1]!.split(/[?#]/)[0]!, 1024);
  const frame: Frame = { abs_path: url, file: url };
  const line = Number(match[2]);
  if (line > 0) frame.line = line;
  const column = Number(match[3]);
  if (column > 0) frame.column = column;
  return frame;
}

function parseLine(raw: string): Frame | undefined {
  const line = raw.trim();
  let name: string | undefined;
  let where: string;
  if (line.startsWith("at ")) {
    // V8: "at fn (url:1:2)", "at url:1:2", "at async fn (url:1:2)".
    const body = line.slice(3);
    const open = body.indexOf(" (");
    if (open > 0 && body.endsWith(")")) {
      name = body.slice(0, open);
      where = body.slice(open + 2, -1);
      // "eval at fn (url:1:2), <anonymous>:3:4": the eval call site. One regular
      // expression for the two parentheses is slow on a line of "((((".
      const nested = where.startsWith("eval at") ? where.slice(where.indexOf("(") + 1) : "";
      const end = /:\d+(?::\d+)?(?=\))/.exec(nested);
      if (end) where = nested.slice(0, end.index + end[0].length);
    } else {
      where = body;
    }
    // An async function with no name has no parentheses: "at async url:1:2".
    if (name) name = name.replace(/^async /, "");
    else where = where.replace(/^async /, "");
  } else {
    // SpiderMonkey and JavaScriptCore: "fn@url:1:2", "@url:1:2".
    const at = line.indexOf("@");
    if (at < 0) return undefined;
    name = line.slice(0, at);
    where = line.slice(at + 1);
    if (name === "global code" || name === "") name = undefined;
  }
  const frame = location(where);
  if (!frame) return undefined;
  if (name && name !== "<anonymous>") frame.function = cut(name, 1024);
  return frame.abs_path || frame.function ? frame : undefined;
}

/** Parses a V8, SpiderMonkey or JavaScriptCore stack. The result is newest first. */
export function parseStack(stack: unknown): Frame[] {
  if (typeof stack !== "string") return [];
  const frames: Frame[] = [];
  for (const raw of stack.split("\n")) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("at ") && !trimmed.includes("@")) continue;
    const frame = parseLine(trimmed);
    if (frame) frames.push(frame);
  }
  // Keep the 200 newest and the 50 oldest, as the server does.
  return frames.length > MAX_FRAMES ? [...frames.slice(0, 200), ...frames.slice(-50)] : frames;
}

/** A value that is not an Error, as text. normalize() cuts it before the encode. */
function describe(value: unknown, scrub: boolean): string {
  try {
    const normal = typeof value === "string" ? value : normalize(value, scrub);
    return cut(String(typeof normal === "string" ? normal : JSON.stringify(normal)), 1024);
  } catch {
    return "[Unserializable]";
  }
}

/** The value, or undefined when a getter or a Proxy of the app throws. */
function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    // The stack is full. A frame that has more stack can send the error.
    if (error instanceof RangeError) throw error;
    return undefined;
  }
}

/**
 * The exception and its linked exceptions (PROTOCOL.md, section 10, "Linked
 * exceptions and exception groups"). The walk is depth first: the exception,
 * then each member of an AggregateError, then the cause. With more than one
 * exception, each one has an `exception_id`, and each linked exception has
 * the type `chained`, a `parent_id` and a `source`.
 */
export function toExceptions(error: unknown, mechanism: Mechanism, scrub = true): ExceptionValue[] {
  const out: ExceptionValue[] = [];
  const seen = new Set<unknown>();
  const walk = (value: unknown, link: Mechanism): void => {
    const empty = value === undefined || value === null;
    // An app can throw null, or reject a promise with no reason.
    if (out.length >= MAX_CHAIN || (empty && out.length) || seen.has(value)) return;
    seen.add(value);
    const id = out.length;
    link.exception_id = id;
    if (
      empty ||
      !attempt(
        () =>
          value instanceof Error ||
          (typeof value === "object" && "stack" in value && "message" in value),
      )
    ) {
      out.push({
        type: "Error",
        message: cut(`Non-Error value: ${describe(value, scrub)}`, 8192),
        mechanism: { ...link, synthetic: true },
      });
      // An ErrorEvent and a PromiseRejectionEvent hold the real error.
      attempt(() => {
        if (empty || !tagOf(value).endsWith("Event")) return;
        const event = value as { error?: unknown; reason?: unknown };
        const source = event.error ? "error" : "reason";
        walk(event[source], { type: "chained", source, parent_id: id });
      });
      return;
    }
    const err = value as Error & { cause?: unknown; errors?: unknown };
    // AggregateError is ES2021, and the browser build targets ES2020.
    const group = typeof AggregateError === "function" && err instanceof AggregateError;
    if (group) link.is_exception_group = true;
    out.push({
      type: cut(safeText(attempt(() => err.name || err.constructor?.name) || "Error"), 256),
      message: cut(attempt(() => String(err.message ?? "")) ?? "[Unreadable]", 8192),
      mechanism: link,
      frames: parseStack(attempt(() => err.stack)),
    });
    const members = group && attempt(() => err.errors);
    if (Array.isArray(members)) {
      members.forEach((member, index) => {
        walk(member, { type: "chained", source: `errors[${index}]`, parent_id: id });
      });
    }
    walk(
      attempt(() => err.cause),
      { type: "chained", source: "cause", parent_id: id },
    );
  };
  walk(error, { ...mechanism });
  // With one exception, the list is not a tree, so the SDK omits the id.
  if (out.length === 1) delete out[0]!.mechanism!.exception_id;
  return out;
}
