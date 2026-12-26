import { createHash } from "node:crypto";

/** The code has this id until the build is complete. A real id has the same length, so the map stays exact. */
const PLACEHOLDER = "6d6f7468-7472-4170-8000-000000000000";

/**
 * The statement at the start of each file. It writes the debug id at the stack of the file, and
 * an SDK of Mothtrap reads it when an error occurs. It runs no text as code, so a Content
 * Security Policy accepts it.
 */
export const STATEMENT: string = `try{(e=>{let t=new e.Error().stack;t&&((e.__mothtrapDebugIds=e.__mothtrapDebugIds||{})[t]="${PLACEHOLDER}")})(globalThis)}catch(e){}`;

/** The comment at the end of a file, before the comment with the name of the map. */
const COMMENT =
  /\n\/\/# debugId=([0-9a-f-]{36})[^\S\n]*(?=\s*(?:\n\/\/# sourceMappingURL=[^\n]*)?\s*$)/i;

/** A UUID of version 5: the same file name and the same code always give the same id. */
export function debugIdOf(file: string, code: string): string {
  const hash = createHash("sha1").update(PLACEHOLDER).update(`${file}\n${code}`).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  return hash.toString("hex", 0, 16).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/** The code with its id, and with the comment of the debug id proposal for ECMA-426. */
export function withDebugId(file: string, code: string): string {
  if (!code.includes(PLACEHOLDER)) return code;
  const id = debugIdOf(file, code);
  const body = code.replaceAll(PLACEHOLDER, id).replace(COMMENT, "").trimEnd();
  const at = body.lastIndexOf("\n//# sourceMappingURL=");
  return at < 0
    ? `${body}\n//# debugId=${id}\n`
    : `${body.slice(0, at)}\n//# debugId=${id}${body.slice(at)}\n`;
}

/** The debug id in the comment of a file. */
export function readDebugId(code: string): string | undefined {
  return COMMENT.exec(code.slice(-4096))?.[1];
}
