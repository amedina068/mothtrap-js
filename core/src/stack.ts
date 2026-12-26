import { BROWSER, runtime } from "./runtime";
import { cleanText } from "./secrets";
import {
  cut,
  hasProxy,
  type KeyRule,
  normalizeMap,
  property,
  safeText,
  sendAll,
  tagOf,
  textOf,
  words,
} from "./serialize";
import type { DebugImage, ExceptionValue, Frame, Mechanism, MothtrapEvent } from "./types";

const MAX_FRAMES = 250;
const MAX_CHAIN = 10;

// Parses "url:line:column" at the end of a location.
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
    if (name === "global code") name = undefined;
  }
  const frame = location(where);
  if (!frame) return undefined;
  if (name && name !== "<anonymous>") frame.function = cut(name, 1024);
  return frame.abs_path || frame.function ? frame : undefined;
}

// The frames that a text can have made. The SDK never opens the file of such a
// frame. Only for Node.
export const doubtful: WeakSet<Frame> = new WeakSet();

// The form of each frame that V8 writes.
const V8_FRAME = /^\s*at .*(?:\)|>|:\w+)$/;

function parse(stack: string, sure?: boolean): Frame[] {
  const lines = stack.split("\n");
  // Each frame of V8 starts with "at". Then a line with "@" is a text, for example an email.
  const isV8 = (line: string) => /^\s*at /.test(line);
  const v8 = lines.some(isV8);
  const frames: Frame[] = [];
  for (const line of lines) {
    // After a line that is not a frame, for example "Caused by: ...", a text can follow.
    if (!BROWSER && line.trim() && !V8_FRAME.test(line)) sure = false;
    const frame = v8 && !isV8(line) ? undefined : parseLine(line);
    if (!frame) continue;
    if (!BROWSER && !sure) doubtful.add(frame);
    frames.push(frame);
  }
  // Keep the 200 newest and the 50 oldest, as the server does.
  return frames.length > MAX_FRAMES ? [...frames.slice(0, 200), ...frames.slice(-50)] : frames;
}

// Parses a V8, SpiderMonkey or JavaScriptCore stack. The result is newest first.
export function parseStack(stack: unknown): Frame[] {
  return typeof stack === "string" ? parse(stack) : [];
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// The file of each stack in the registry. An event parses only the new stacks.
const fileOf = new Map<string, string>();

// The debug ids of the files in the stacks (PROTOCOL.md, section 10, "debug_meta"). The code
// that @mothtrap/vite puts into each file writes the id at the stack of that file, so the
// first frame is the file.
export function debugMeta(exceptions: ExceptionValue[] = []): MothtrapEvent["debug_meta"] {
  const ids = (globalThis as { __mothtrapDebugIds?: Record<string, string> }).__mothtrapDebugIds;
  const files = new Set(exceptions.flatMap(({ frames = [] }) => frames.map((at) => at.abs_path)));
  files.delete(undefined);
  const images: DebugImage[] = [];
  for (const stack in files.size ? ids : {}) {
    let file = fileOf.get(stack);
    if (file === undefined) {
      // The first line of a V8 stack is "Error".
      file = runtime.pathOf(parseStack(stack.split("\n", 2).join("\n"))[0]?.abs_path ?? "");
      fileOf.set(stack, file);
    }
    const id: unknown = ids![stack];
    // Another script can write here. The first id of a file wins: a library in the file can
    // have an id too.
    if (file && typeof id === "string" && UUID.test(id) && files.delete(file))
      images.push({ type: "sourcemap", code_file: file, debug_id: id });
    if (!files.size || images.length > 99) break;
  }
  return images.length ? { images } : undefined;
}

// The code that Node writes before the name of a SyntaxError: the place, the line and the
// carets. A message comes after a name and ": ", so it cannot make this form.
const CODE_FRAME = /^(?!.*: ).*:\d+\n.*\n[ \t]*\^+\n\n?(?=[^\n:]+: )/;
// The first line of an error that had no message when the app made it.
const NO_MESSAGE = /^[\w$]*(?:Error|Exception)(?: \[\w+\]: )?$/;

// An object of JSON, and not an error of a library or of another realm. In JSON, each field is
// enumerable. V8 writes a stack that is not.
function isData(error: object): boolean {
  const parent = Object.getPrototypeOf(error);
  return (
    (!parent || !Object.getPrototypeOf(parent)) &&
    Object.prototype.propertyIsEnumerable.call(error, "stack")
  );
}

// The frames of an error. V8 writes the name and the message before the frames,
// and a client of the app can choose a part of the message. So the SDK removes
// the message first: a line of it is never a frame.
function framesOf(error: Error, stack: unknown = attempt(() => error.stack)): Frame[] {
  if (typeof stack !== "string") return [];
  const message = attempt(() => String(error.message ?? "")) ?? "";
  // The first text is the name. The app can change the name of the error after the throw.
  for (const start of [/^.*?: /.exec(stack)?.[0], ""]) {
    const title = start + message;
    if (stack.startsWith(title) && (stack[title.length] ?? "\n") === "\n")
      return parse(stack.slice(title.length), true);
  }
  if (BROWSER) return parse(stack);
  const code = CODE_FRAME.exec(stack);
  if (code) return framesOf(error, stack.slice(code[0].length));
  const [first = "", ...lines] = stack.split("\n");
  if (first === attempt(() => error.name) || NO_MESSAGE.test(first))
    return parse(lines.join("\n"), true);
  // The app changed the message, or it wrote the stack. The SDK does not know where the
  // message ends, so it only removes the lines that the message still has.
  const known = new Set(message.split("\n").map((line) => line.trim()));
  const last = message.slice(message.lastIndexOf("\n") + 1).trim();
  const others = lines.filter((line) => {
    const part = line.trim();
    return !part || !(known.has(part) || last.startsWith(part));
  });
  if (!/^[^@]*: /.test(first)) others.unshift(first);
  const frames = parse(others.join("\n"));
  return frames.length ? frames : parse(stack);
}

// The value, or undefined when a getter or a Proxy of the app throws.
export function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    // The stack is full. A frame that has more stack can send the error.
    if (error instanceof RangeError) throw error;
    return undefined;
  }
}

/**
 * The type and the message of a thrown value. The SDK makes the type when the value is not an
 * error. With `clean`, the message has no secret. Only Node does it.
 */
export function titleOf(
  value: unknown,
  rule?: KeyRule,
  clean?: boolean,
): { type: string; message: string; synthetic?: boolean } {
  if (
    attempt(
      () =>
        value instanceof Error ||
        (value && typeof value === "object" && "stack" in value && "message" in value),
    )
  ) {
    const error = value as Error;
    let message = attempt(() => String(error.message ?? "")) ?? "[Unreadable]";
    if (!BROWSER && clean) message = cleanText(message, rule);
    return {
      type: cut(safeText(attempt(() => error.name || error.constructor?.name) || "Error"), 256),
      message: cut(message, 8192),
    };
  }
  let text = textOf(value, rule);
  if (!BROWSER && clean) text = cleanText(text, rule);
  const message = cut(`Non-Error value: ${cut(text, 1024)}`, 8192);
  return { type: "Error", message, synthetic: true };
}

const SAFE_FIELDS = ["code", "errno", "syscall", "status", "statusCode"];
// The fields that the event has in another place.
const KNOWN_FIELDS = /^(name|message|stack|cause|errors)$/;
/**
 * The words of a field that holds a request, an answer or a part of one, for
 * example responseBody. They never go out, at each depth.
 */
const PRIVATE_FIELDS =
  /request|response|header|body|(^|[^a-z])(config|doc|content|history|(kw)?args|req|resp?)([^a-z]|$)/m;

/**
 * The fields of an error for the context "exception": a short safe list, also
 * from its class, or all its own fields too. It runs no accessor of the app.
 */
export function errorFields(
  error: unknown,
  all: boolean | undefined,
  rule: KeyRule,
): Record<string, unknown> | undefined {
  try {
    // A text has the fields 0, 1, 2 and so on.
    if (typeof error !== "object" || (!BROWSER && hasProxy(error))) return undefined;
    const out: Record<string, unknown> = {};
    const own = all ? Object.keys(error as object).slice(0, 100) : [];
    for (const key of [...SAFE_FIELDS, ...own]) {
      const value = property(error, key)?.value;
      if (
        all
          ? !KNOWN_FIELDS.test(key)
          : /^[nb]/.test(typeof value) || (typeof value === "string" && value.length <= 64)
      )
        out[key] = value;
    }
    const visible = (key: string, param?: boolean) =>
      PRIVATE_FIELDS.test(words(key)) ? 3 : rule(key, param);
    return normalizeMap(out, visible, "auto", !BROWSER && rule !== sendAll);
  } catch {
    // A hostile field never costs the event.
    return undefined;
  }
}

/**
 * The exception and its linked exceptions (PROTOCOL.md, section 10, "Linked
 * exceptions and exception groups"). The walk is depth first: the exception,
 * then each member of an AggregateError, then the cause. With more than one
 * exception, each one has an `exception_id`, and each linked exception has
 * the type `chained`, a `parent_id` and a `source`. `place` is a stack for a
 * value that has none.
 */
export function toExceptions(
  error: unknown,
  mechanism: Mechanism,
  rule?: KeyRule,
  place?: string,
): ExceptionValue[] {
  const out: ExceptionValue[] = [];
  const seen = new Set<unknown>();
  const walk = (value: unknown, link: Mechanism): void => {
    const empty = value === undefined || value === null;
    // An app can throw null, or reject a promise with no reason.
    if (out.length >= MAX_CHAIN || (empty && out.length) || seen.has(value)) return;
    seen.add(value);
    const id = out.length;
    link.exception_id = id;
    const { synthetic, ...title } = titleOf(value, rule, true);
    if (synthetic) {
      const frames = parseStack(id ? "" : place);
      out.push({
        ...title,
        mechanism: { ...link, synthetic },
        ...(frames.length ? { frames } : {}),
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
    const frames = framesOf(err);
    // An answer of an API can have the fields of an error. Its stack is only a text.
    if (!BROWSER && attempt(() => isData(err)) !== false)
      for (const frame of frames) doubtful.add(frame);
    out.push({ ...title, mechanism: link, frames });
    const members = group && attempt(() => err.errors);
    if (Array.isArray(members)) {
      members.forEach((member, index) => {
        walk(member, { type: "chained", source: `errors[${index}]`, parent_id: id });
      });
    }
    // SuppressedError is the error of a "using" block: the new error, and the error before it.
    const suppressed = attempt(() => err.name) === "SuppressedError";
    for (const source of suppressed ? ["error", "suppressed", "cause"] : ["cause"]) {
      walk(
        attempt(() => (err as any)[source]),
        { type: "chained", source, parent_id: id },
      );
    }
  };
  walk(error, { ...mechanism });
  // With one exception, the list is not a tree, so the SDK omits the id.
  if (out.length === 1) delete out[0]!.mechanism!.exception_id;
  return out;
}
