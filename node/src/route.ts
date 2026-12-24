// The name of an Express request: the method and the full route template.
// Express keeps the path of the route, but not the paths of the routers above
// it. So this finds the route in the routers of the app. It only reads, and it
// runs only the patterns that Express made from a text. If one part of the
// template is not certain, the request has no name.

import type { RequestLike } from "./request";

interface Mount {
  /** The template, for example "/shops/:shop". */
  name: string;
  /** The part of the URL that the template matches, for example "/shops/9". */
  used: string;
}

/** The most layers that one search reads. */
const MAX_LAYERS = 20_000;

const parts = (path: string): string[] => path.split("/").filter(Boolean);
const join = (list: string[]): string => list.map((part) => `/${part}`).join("");

// The forms of "/shops/:shop" in Express 4: "^\/shops(?:\/([^/]+?))\/?(?=\/|$)",
// and before 4.20 "^\/shops\/(?:([^\/]+?))\/?(?=\/|$)".
const PARAM = /(\(\?:\\\/|\\\/\(\?:)\(\[\^\\?\/\]\+\?\)\)/g;
const PATTERN = /^\^((?:\\[/.]|[\w~%@:-])*)\\\/\?\(\?=\\\/\|\$\)$/;

// Express 4 keeps the pattern and the names of the parameters.
function fromPattern({ regexp, keys }: any): string | undefined {
  let count = 0;
  const text = PATTERN.exec(regexp.source.replace(PARAM, () => `\\/:${keys[count++]?.name}`))?.[1];
  // With the flag g, a pattern is of the app, and it changes when it runs.
  return regexp.global || count !== keys.length ? undefined : text?.replaceAll("\\", "");
}

// The part of the path that the layer matches. Undefined when it matches
// nothing, and null when the layer is not certain: its path is a regular
// expression of the app, or Express does not keep its template.
function matchLayer(layer: any, path: string): Mount | undefined | null {
  const { regexp, matchers, rawPath, route } = layer;
  // A router with no mount path uses no part of the URL.
  if (layer.slash || regexp?.fast_slash) return { name: "", used: "" };
  if (regexp) {
    const name = route ? "" : fromPattern(layer);
    if (name === undefined) return null;
    const hit = regexp.exec(path);
    return hit ? { name, used: hit[0] } : undefined;
  }
  for (const [index, match] of matchers.entries()) {
    // Express before 5.3 has no text of the path. There, "match" is the name of
    // the function that Express makes from a text.
    const text = Array.isArray(rawPath) ? rawPath[index] : rawPath;
    if (typeof text !== "string" && (text !== undefined || match.name !== "match")) return null;
    const hit = match(path);
    if (!hit) continue;
    // With no parameter, the template is the path.
    const known = text || route || Object.keys(hit.params).length === 0;
    return known ? { name: text ?? hit.path, used: hit.path } : null;
  }
  return undefined;
}

// True when the route is in these layers. A router can contain itself.
function holds(layers: any, route: unknown, seen = new Set()): boolean {
  if (!Array.isArray(layers) || seen.has(layers)) return false;
  seen.add(layers);
  return layers.some((layer) => layer.route === route || holds(layer.handle?.stack, route, seen));
}

// The mount of the route. Null when it is not certain: a router can have two
// mount paths that match the URL, and Express does not tell which one it used.
function find(
  layers: any[],
  route: unknown,
  path: string,
  budget: { layers: number },
): Mount | undefined | null {
  let found: Mount | undefined;
  for (const layer of layers) {
    // A router can contain itself.
    if (--budget.layers < 0) return null;
    const inner = layer.handle?.stack;
    if (layer.route !== route && !Array.isArray(inner)) continue;
    const mount = matchLayer(layer, path);
    if (mount === undefined) continue;
    if (!mount) {
      if (holds([layer], route)) return null;
      continue;
    }
    let next: Mount | undefined | null = { name: "", used: "" };
    if (layer.route !== route) {
      next = find(inner, route, path.slice(mount.used.length) || "/", budget);
      if (next === null) return null;
      if (!next) continue;
      next = {
        name: join(parts(mount.name)) + next.name,
        used: join(parts(mount.used)) + next.used,
      };
    }
    if (found && (found.name !== next.name || found.used !== next.used)) return null;
    found = next;
  }
  return found;
}

// For example "GET /shops/:shop/orders/:id", or undefined when it is not certain.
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
    // An app with two mount paths tells only the last one.
    if (parts(above).some((part, at) => part[0] !== ":" && part !== start[at])) return undefined;
    // app.router throws in Express 4.
    const mount = find((app._router ?? app.router).stack, route, join(path) || "/", {
      layers: MAX_LAYERS,
    });
    // baseUrl is another path when the route is not the one that runs now, and
    // when a router holds the app.
    if (!mount || !(join(start) + mount.used).startsWith(req.baseUrl ?? "")) return undefined;
    const name = join(parts(above)) + mount.name;
    return `${req.method!.toUpperCase()} ${name && route.path === "/" ? name : name + route.path}`;
  } catch {
    return undefined;
  }
}
