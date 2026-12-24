/** A lowercase UUID v4. */
export function uuid(): string {
  const c = globalThis.crypto;
  // A page with no HTTPS has no randomUUID.
  if (c?.randomUUID) return c.randomUUID();
  // The id of an event is not a secret, so Math.random is sufficient.
  return "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
    ((Math.random() * 16) | 0).toString(16),
  );
}
