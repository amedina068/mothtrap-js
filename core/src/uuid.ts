import { BROWSER, runtime } from "./runtime";

/**
 * A lowercase UUID v4 for the id of an event. It never throws: with no crypto, the
 * id is weaker, and that is better than no event. Do not use it for a secret.
 */
export function uuid(): string {
  // Node 18 has no global crypto.
  const c = globalThis.crypto ?? (BROWSER ? undefined : runtime.crypto);
  // A page with no HTTPS has no randomUUID.
  if (c?.randomUUID) return c.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
    ((c?.getRandomValues(new Uint8Array(1))[0] ?? Math.random() * 256) & 15).toString(16),
  );
}
