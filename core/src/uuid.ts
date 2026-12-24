/** A lowercase UUID v4. */
export function uuid(): string {
  const c = globalThis.crypto;
  // A page with no HTTPS has no randomUUID.
  if (c.randomUUID) return c.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
    (c.getRandomValues(new Uint8Array(1))[0]! % 16).toString(16),
  );
}
