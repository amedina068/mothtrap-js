import { createHash } from "node:crypto";

/** The code has this id until the build is complete. A real id has the same length, so the map stays exact. */
const PLACEHOLDER = "6d6f7468-7472-4170-8000-000000000000";

/**
 * The statement at the start of each file. It writes the debug id at the stack of the file, and
 * an SDK of Mothtrap reads it when an error occurs. It runs no text as code, so a Content
 * Security Policy accepts it.
 */
export const STATEMENT: string = `try{(e=>{let t=new e.Error().stack;t&&((e.__mothtrapDebugIds=e.__mothtrapDebugIds||{})[t]="${PLACEHOLDER}")})(globalThis)}catch(e){}`;

/** The place of the id in the statement, also after a minifier. The app has no code before it. */
const STATEMENT_ID = new RegExp(`(__mothtrapDebugIds[^"'\`]{0,80}=\\s*(["'\`]))${PLACEHOLDER}\\2`);

// The comments at the end of a file. A quote or a backtick means that the text is in a string of
// the app, and the plugin changes nothing in the code of the app.
const MAP_COMMENT = /\n\/\/# sourceMappingURL=[^\s'"`*]+\s*$/;
const ID_COMMENT =
  /\n\/\/# debugId=([0-9a-f-]{36})[^\S\n]*(?=\s*(?:\n\/\/# sourceMappingURL=[^\s'"`*]+)?\s*$)/i;

/** A UUID of version 5: the same file name and the same code always give the same id. */
export function debugIdOf(file: string, code: string): string {
  const hash = createHash("sha1").update(PLACEHOLDER).update(`${file}\n${code}`).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  return hash.toString("hex", 0, 16).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/** The code with its id, and with the comment of the debug id proposal for ECMA-426. */
export function withDebugId(file: string, code: string): string {
  if (!STATEMENT_ID.test(code)) return code;
  const id = debugIdOf(file, code);
  const body = code
    .replace(STATEMENT_ID, (_, start, quote) => start + id + quote)
    .replace(ID_COMMENT, "");
  const comment = `//# debugId=${id}`;
  const at = body.search(MAP_COMMENT);
  if (at >= 0) return `${body.slice(0, at)}\n${comment}${body.slice(at)}`;
  return `${body}${body.endsWith("\n") ? "" : "\n"}${comment}\n`;
}

/** The debug id in the comment of a file. */
export function readDebugId(code: string): string | undefined {
  return ID_COMMENT.exec(code.slice(-4096))?.[1];
}
