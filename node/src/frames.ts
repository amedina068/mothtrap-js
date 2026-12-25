import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { cutString, doubtful, type ExceptionValue, type Frame, hideUserInfo } from "@mothtrap/core";

// A source file larger than this has no context lines.
export const MAX_SOURCE_BYTES: number = 1024 * 1024;
const MAX_CACHED_FILES = 50;
// The source lines are most of the cost of a frame, so an event has them for few frames.
const MAX_CONTEXT_FRAMES = 50;
// The scrubber reads more of a line than the event gets. Else it misses a secret at the cut.
const MAX_LINE_READ = 8192;
const MAX_LINE = 1024;

// A path of a stack frame as a file path: file:///app/a.mjs becomes /app/a.mjs.
export function framePath(raw: string): string {
  if (!raw.startsWith("file://")) return raw;
  try {
    return fileURLToPath(raw);
  } catch {
    return raw;
  }
}

/**
 * The in-app rule of the Mothtrap server (docs/event-model.md, "In-app
 * frames"). A frame of node_modules or of the Node internals is not in-app.
 */
export function isInApp(path: string): boolean {
  const unix = path.replaceAll("\\", "/");
  if (/\/(node_modules|vendor|site-packages|dist-packages)\//.test(unix)) return false;
  if (unix.startsWith("/usr/lib/") || unix.startsWith("/usr/local/lib/")) return false;
  return !(unix.startsWith("<") || unix.startsWith("node:"));
}

// The files that can hold the source of a frame.
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx|vue|svelte)$/i;
// A network path of Windows (\\host\share), and the folders whose files are not on the disk.
const NOT_DISK = /^(?:[\\/]{2}|\/(?:proc|sys|dev|net)\/)/i;

// A name that starts with a point, but not the usual folders of a build and of pnpm.
const HIDDEN =
  /(?:^|[\\/])\.(?!\.?[\\/]|(?:next|nuxt|output|build|dist|svelte-kit|vercel|netlify|aws-sam|pnpm)[\\/])/;

// True when the SDK can open the file of a frame. A frame comes from a text, so
// the SDK opens only a source file. A file or a folder with a name that starts
// with a point can hold a secret. The folder of the app itself can have such a name.
export function isSource(path: string, root: string, from: typeof relative = relative): boolean {
  return SOURCE.test(path) && !NOT_DISK.test(path) && !HIDDEN.test(from(root, path));
}

// Node writes the real path of a file, and the root of the app can be a link.
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

// Reads the source lines around a line from disk. It keeps the newest 50 files.
export class SourceReader {
  private readonly cache = new Map<string, string[] | null>();

  context(path: string, line: number, count: number): Frame["context"] | undefined {
    if (count <= 0 || line < 1) return undefined;
    const lines = this.lines(path);
    const index = line - 1;
    if (!lines || index >= lines.length) return undefined;
    const start = Math.max(0, index - count);
    const context: NonNullable<Frame["context"]> = { line: lines[index]! };
    const pre = lines.slice(start, index);
    const post = lines.slice(index + 1, index + 1 + count);
    if (pre.length > 0) context.pre = pre;
    if (post.length > 0) context.post = post;
    return context;
  }

  private lines(path: string): string[] | null {
    if (this.cache.has(path)) {
      const lines = this.cache.get(path) ?? null;
      // Move the file to the end: the cache drops the oldest file first.
      this.cache.delete(path);
      this.cache.set(path, lines);
      return lines;
    }
    let lines: string[] | null = null;
    try {
      const stat = statSync(path);
      if (stat.isFile() && stat.size <= MAX_SOURCE_BYTES) {
        lines = readFileSync(path, "utf8")
          .split("\n")
          .map((text) => text.replace(/\r$/, "").slice(0, MAX_LINE_READ));
      }
    } catch {
      // The file is not there or cannot be read. The frame gets no context.
    }
    if (this.cache.size >= MAX_CACHED_FILES) {
      this.cache.delete(this.cache.keys().next().value as string);
    }
    this.cache.set(path, lines);
    return lines;
  }
}

// Replaces each JSON Web Token in a run of [A-Za-z0-9_.-]: two parts that start
// with eyJ, then a part that can be empty. One regular expression for the token
// is slow on a long line of "eyJ-eyJ-".
function scrubJwt(run: string): string {
  if (!run.includes(".eyJ")) return run;
  const parts = run.split(".");
  const out: string[] = [];
  for (let n = 0; n < parts.length; n++) {
    const part = parts[n]!;
    const start = n + 2 < parts.length ? part.search(/\beyJ[\w-]/) : -1;
    if (start >= 0 && /^eyJ[\w-]/.test(parts[n + 1]!)) {
      out.push(`${part.slice(0, start)}[Filtered]`);
      n += 2;
    } else {
      out.push(part);
    }
  }
  return out.join(".");
}

// The value patterns of the PHP SDK for free text. A source line can hold a
// secret, for example a token in a test file. With scrub, each match becomes
// [Filtered].
const SECRET_PATTERNS: [RegExp, string | ((run: string) => string)][] = [
  // The password in the user info of a URL: scheme://user:password@host. The
  // pattern does not read the scheme: that is slow on a long line of "a.a.a.".
  [/(:\/\/[^\s/:@]*):[^\s/@]+@/g, "$1:[Filtered]@"],
  // A Mothtrap key: mts_ and mtp_, or rbs_ and rbp_ from before the rename.
  [/\b(?:mt|rb)[sp]_[0-9a-f]{32}\b/g, "[Filtered]"],
  // A JSON Web Token.
  [/[\w.-]+/g, scrubJwt],
  // A bearer token of 8 or more characters with a digit or a symbol.
  [/\b(bearer)\s+(?=[A-Za-z0-9._~+/=|-]*[0-9._~+/=|-])[A-Za-z0-9._~+/=|-]{8,}/gi, "$1 [Filtered]"],
];

// Replaces the secrets of the value patterns in a line with [Filtered].
export function scrubText(text: string): string {
  let out = text;
  for (const [pattern, by] of SECRET_PATTERNS) out = out.replace(pattern, by as string);
  return hideUserInfo(out);
}

export interface FrameOptions {
  projectRoot: string;
  contextLines: number;
  /** The newest in-app frames of each exception that get their source lines. */
  contextFrames: number;
  inAppInclude: string[];
  inAppExclude: string[];
  scrub: boolean;
}

function matchesPrefix(path: string, prefix: string, root: string): boolean {
  if (path.startsWith(prefix)) return true;
  return !isAbsolute(prefix) && path.startsWith(`${root}${sep}${prefix}`);
}

// The explicit in-app rule of the app, or undefined when no rule matches.
// With no rule, the frame has no in_app and the server applies its rule.
function explicitInApp(path: string, options: FrameOptions): boolean | undefined {
  if (options.inAppExclude.some((prefix) => matchesPrefix(path, prefix, options.projectRoot)))
    return false;
  if (options.inAppInclude.some((prefix) => matchesPrefix(path, prefix, options.projectRoot)))
    return true;
  return undefined;
}

// Scrubs each line, then cuts it.
function cleanContext(
  context: NonNullable<Frame["context"]>,
  scrub: boolean,
): NonNullable<Frame["context"]> {
  const clean = (line: string) => cutString(scrub ? scrubText(line) : line, MAX_LINE);
  const out: NonNullable<Frame["context"]> = {};
  if (context.pre) out.pre = context.pre.map(clean);
  if (context.line !== undefined) out.line = clean(context.line);
  if (context.post) out.post = context.post.map(clean);
  return out;
}

// Changes the frames of Node: a file URL becomes a path, file is relative to
// the project root, and an in-app frame gets its source lines.
export function prepareFrames(
  exceptions: ExceptionValue[],
  options: FrameOptions,
  reader: SourceReader,
): void {
  let read = 0;
  const { projectRoot } = options;
  let realRoot: string | undefined;
  const inRealRoot = (path: string) => {
    realRoot ??= realPath(projectRoot);
    return isSource(path, realRoot);
  };
  for (const exception of exceptions) {
    let left = options.contextFrames;
    for (const frame of exception.frames ?? []) {
      if (!frame.abs_path) continue;
      const path = framePath(frame.abs_path);
      frame.abs_path = path;
      frame.file = path;
      if (isAbsolute(path)) {
        const local = relative(projectRoot, path);
        if (local && !local.startsWith("..") && !isAbsolute(local)) frame.file = local;
      }
      const inApp = explicitInApp(path, options);
      if (inApp !== undefined) frame.in_app = inApp;
      if (
        (inApp ?? isInApp(path)) &&
        isAbsolute(path) &&
        frame.line &&
        !doubtful.has(frame) &&
        (isSource(path, projectRoot) || inRealRoot(path)) &&
        read < MAX_CONTEXT_FRAMES &&
        left-- > 0
      ) {
        read++;
        const context = reader.context(path, frame.line, options.contextLines);
        if (context) frame.context = cleanContext(context, options.scrub);
      }
    }
  }
}
