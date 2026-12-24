import { BROWSER, runtime } from "./runtime";

/**
 * A lowercase UUID v4 for the id of an event. It never throws: with no crypto, the
 * id is weaker, and that is better than no event. Do not use it for a secret.
 */
export function uuid(): string {
  let bytes = new Uint8Array(30);
  try {
    // Node 18 has no global crypto.
    ((BROWSER ? undefined : runtime.crypto) ?? crypto).getRandomValues(bytes);
  } catch {
    bytes = bytes.map(() => Math.random() * 256);
  }
  let at = 0;
  return "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
    (bytes[at++]! & 15).toString(16),
  );
}
