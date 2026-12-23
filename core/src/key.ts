// The key of a project is a secret. It never goes into a log line.

/**
 * The problem of a key that cannot go into a header, or undefined. An HTTP
 * library puts such a header value into the text of its error.
 */
export function keyProblem(key: unknown): string | undefined {
  return typeof key === "string" && /[^!-~]/.test(key)
    ? "The key has a space, a line break or another bad character. The SDK sends nothing. Copy the key again."
    : undefined;
}

/** The text with [Filtered] in the place of the key. */
export function hideKey(text: string, key: unknown): string {
  if (typeof key !== "string" || key.length < 8 || keyProblem(key)) return text;
  return text.replaceAll(key, "[Filtered]").replaceAll(encodeURIComponent(key), "[Filtered]");
}
