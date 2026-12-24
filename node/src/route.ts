// The name of an Express request: the method and the full route template.
// Express keeps the path of the route, but not the paths of the routers above
// it. So this finds the route in the routers of the app. It only reads, and it
// calls only the patterns of Express, which change nothing. If one part of the
// template is not certain, the request has no name.

import type { RequestLike } from "./request";

interface Mount {
  /** The template, for example "/shops/:shop". It throws when it is not certain. */
  name: () => string;
  /** The part of the URL that the template matches, for example "/shops/9". */
  used: string;
}

const parts = (path: string): string[] => path.split("/").filter(Boolean);
const join = (list: string[]): string => list.map((part) => `/${part}`).join("");

// The forms of "/shops/:shop" in Express 4: "^\/shops(?:\/([^/]+?))\/?(?=\/|$)",
// and before 4.20 "^\/shops\/(?:([^\/]+?))\/?(?=\/|$)".
const PARAM = /(\(\?:\\\/|\\\/\(\?:)\(\[\^\\?\/\]\+\?\)\)/g;
const PATTERN = /^\^((?:\\[/.]|[\w~%@:-])*)\?\(\?=\\\/\|\$\)$/;

// Express 4 keeps the pattern and the names of the parameters.
function fromPattern(source: string, keys: { name: string }[]): string {
  let count = 0;
  const text = PATTERN.exec(source.replace(PARAM, () => `\\/:${keys[count++]!.name}`))?.[1];
  if (text === undefined || count !== keys.length) throw new Error("No template");
  return text.replaceAll("\\", "");
}

// Express before 5.3 gives only the values of the parameters. Put the names in
// their places. Then change each value and match again: if a name is not in its
// place, the pattern gives other values.
function fromValues(match: (path: string) => any, path: string): string {
  const { path: used, params } = match(path);
  const left = Object.entries(params).reverse();
  const names = parts(used).reverse();
  const probe = [...names];
  for (const [at, part] of names.entries()) {
    const found = left.findIndex(([, value]) => value === decodeURIComponent(part));
    if (found < 0) continue;
    names[at] = `:${left.splice(found, 1)[0]![0]}`;
    probe[at] = `${part}_`;
  }
  const again = match(join(probe.reverse()))?.params;
  if (Object.keys(params).some((key) => again?.[key] !== `${params[key]}_`)) {
    throw new Error("No template");
  }
  return names.reverse().join("/");
}

function matchLayer(layer: any, path: string): Mount | undefined {
  const { regexp, matchers, rawPath } = layer;
  // A router with no mount path uses no part of the URL.
  if (layer.slash || regexp?.fast_slash) return { name: () => "", used: "" };
  if (regexp) {
    const hit = regexp.exec(path);
    return hit && { name: () => fromPattern(regexp.source, layer.keys), used: hit[0] };
  }
  for (const match of matchers) {
    const hit = match(path);
    if (!hit) continue;
    const name = () => {
      if (match.name === "regexpMatcher") throw new Error("No template");
      return typeof rawPath === "string" ? rawPath : fromValues(match, path);
    };
    return { name, used: hit.path };
  }
  return undefined;
}

function find(layers: any[], route: unknown, path: string): Mount | undefined {
  for (const layer of layers) {
    const inner = layer.handle?.stack;
    if (layer.route !== route && !inner) continue;
    const mount = matchLayer(layer, path);
    if (!mount) continue;
    if (!inner) return { name: () => "", used: "" };
    const below = find(inner, route, path.slice(mount.used.length) || "/");
    if (below) {
      return {
        name: () => join(parts(mount.name())) + below.name(),
        used: join(parts(mount.used)) + below.used,
      };
    }
  }
  return undefined;
}

/** For example "GET /shops/:shop/orders/:id", or undefined when it is not certain. */
export function routeName(req: RequestLike): string | undefined {
  const { route, app } = req;
  // A pattern or a list of paths is not a template.
  if (typeof route?.path !== "string") return undefined;
  try {
    // path() is the mount path of an app in another app.
    const above: string = app.path();
    if (!/^[\w~%@:./-]*$/.test(above)) return undefined;
    const path = parts(req.originalUrl!.split(/[?#]/)[0]!);
    const start = path.splice(0, parts(above).length);
    // app.router throws in Express 4.
    const mount = find((app._router ?? app.router).stack, route, join(path) || "/");
    // baseUrl is another path when the route is not the one that runs now, and
    // when a router holds the app.
    if (!mount || !(join(start) + mount.used).startsWith(req.baseUrl ?? "")) return undefined;
    const name = join(parts(above)) + mount.name();
    return `${req.method!.toUpperCase()} ${name && route.path === "/" ? name : name + route.path}`;
  } catch {
    return undefined;
  }
}
