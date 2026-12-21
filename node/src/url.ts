// The scheme rule of PROTOCOL.md, section 2. A server SDK sends the key in
// each request, so it uses HTTPS for a public host. It can use HTTP for an
// internal host only. The check reads the URL text only. It does no DNS lookup.

const INTERNAL_NAMES = ["localhost", "test", "internal", "local"];

function isInternalIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part > 255))
    return false;
  const [first, second] = parts as [number, number];
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
}

function isInternalIpv6(address: string): boolean {
  if (address === "::1") return true;
  if (/^f[cd][0-9a-f]{0,2}:/.test(address)) return true;
  // The URL parser writes ::ffff:127.0.0.1 as ::ffff:7f00:1.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(address);
  if (!mapped) return false;
  const high = Number.parseInt(mapped[1]!, 16);
  const low = Number.parseInt(mapped[2]!, 16);
  return isInternalIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
}

/**
 * Tells if the host is internal: localhost, a name with no dot (a Docker
 * Compose service), a name that ends in .localhost, .test, .internal or
 * .local, a loopback or private IPv4 address, ::1 or a unique local IPv6
 * address. A link-local address is not internal, because cloud metadata
 * services use it.
 */
export function isInternalHost(hostname: string): boolean {
  let host = hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) return isInternalIpv6(host.slice(1, -1));
  if (/^[\d.]+$/.test(host)) return isInternalIpv4(host);
  const absolute = host.endsWith(".");
  if (absolute) host = host.slice(0, -1);
  if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(host)) return false;
  const labels = host.split(".");
  // A trailing dot makes a name absolute. "ai." is a public top-level domain.
  if (labels.length === 1) return host === "localhost" || !absolute;
  return INTERNAL_NAMES.includes(labels[labels.length - 1]!);
}

/** Returns why the SDK must not send to the URL, or undefined when the URL is safe. */
export function urlProblem(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "The URL is not valid. Set MOTHTRAP_URL to the base URL of the server, for example https://errors.example.com.";
  }
  if (url.username || url.password) {
    return "The URL has user info. Remove the user name and the password from MOTHTRAP_URL.";
  }
  if (url.protocol === "https:") return undefined;
  if (url.protocol === "http:" && isInternalHost(url.hostname)) return undefined;
  return "The URL must start with https://. The SDK accepts http:// only for an internal host: localhost, a name with no dot, *.test, *.internal, *.local, *.localhost, or a loopback or private IP address.";
}
