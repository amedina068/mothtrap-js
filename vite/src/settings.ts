import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

export interface MothtrapOptions {
  /** The URL of your Mothtrap server. The default is `MOTHTRAP_URL`, then the login of the CLI. */
  url?: string | undefined;
  /** An API token. The default is `MOTHTRAP_TOKEN`, then the login of the CLI. */
  token?: string | undefined;
  /** The id or the slug of the project. The default is `MOTHTRAP_PROJECT`, then `.mothtrap.json`. */
  project?: string | number | undefined;
}

export interface Settings {
  url: string;
  token: string;
  /** True when the token is the login of the CLI. */
  login: boolean;
  /** Without a project, the upload uses the only project of the token. */
  project: string | undefined;
}

/** A sentence that tells why the plugin does not upload, and what to do. */
export class Problem extends Error {}

type Env = Record<string, string | undefined>;

export const LOGIN = "npx @mothtrap/cli auth login";

const text = (value: unknown): string | undefined =>
  (typeof value === "string" || typeof value === "number") && String(value).trim()
    ? String(value).trim()
    : undefined;

function read(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** The address of the server with no slash at the end. */
function serverUrl(value: string): string {
  let url: URL | undefined;
  try {
    url = new URL(value);
  } catch {}
  if (
    !url ||
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Problem(
      "The URL of the Mothtrap server is not valid. Use a URL such as https://errors.example.com.",
    );
  return url.href.replace(/\/+$/, "");
}

/** `.mothtrap.json` of the app, or of the nearest parent folder. It never holds a token. */
function projectFile(root: string): { url?: unknown; project?: unknown } {
  for (let folder = root; ; folder = dirname(folder)) {
    const path = join(folder, ".mothtrap.json");
    const content = read(path);
    if (content !== undefined) {
      try {
        const value = JSON.parse(content);
        if (value && typeof value === "object") return value;
      } catch {}
      throw new Problem(`${path} is not a JSON object. Correct the file.`);
    }
    if (dirname(folder) === folder) return {};
  }
}

/** The file that `mothtrap auth login` writes: TOML with the texts `url` and `token`. */
function loginFile(env: Env): { url?: string | undefined; token?: string | undefined } {
  const base =
    process.platform === "win32"
      ? env.APPDATA
      : env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
        ? env.XDG_CONFIG_HOME
        : join(env.HOME || homedir(), ".config");
  const content = base && read(join(base, "mothtrap", "config.toml"));
  if (!content) return {};
  const value = (key: string): string | undefined => {
    const line = new RegExp(`^\\s*${key}\\s*=\\s*(?:'([^'\\n]*)'|("(?:[^"\\\\\\n]|\\\\.)*"))`, "m");
    const found = line.exec(content);
    try {
      return text(found?.[2] ? JSON.parse(found[2]) : found?.[1]);
    } catch {
      return undefined;
    }
  };
  return { url: value("url"), token: value("token") };
}

/**
 * Finds the server, the token and the project, or throws a `Problem`. The order is: the option,
 * the env (also the `.env` files of the app), `.mothtrap.json`, and the login of the CLI. The
 * token of the login goes only to the server of the login. A pull request can change
 * `.mothtrap.json`, so its URL gets a token only if it is also the URL of the login.
 */
export function findSettings(
  options: MothtrapOptions,
  root: string,
  appEnv: Env,
  env: Env = process.env,
): Settings {
  const file = projectFile(root);
  const login = loginFile(env);
  const loginUrl = login.url && serverUrl(login.url);
  const own = text(options.url) ?? text(appEnv.MOTHTRAP_URL);
  const named = own ?? text(file.url);
  const url = named ? serverUrl(named) : loginUrl;
  const token = text(options.token) ?? text(appEnv.MOTHTRAP_TOKEN);
  const project =
    text(options.project) ?? text(appEnv.MOTHTRAP_PROJECT) ?? text(file.project) ?? undefined;
  if (url && token && (own || url === loginUrl)) return { url, token, login: false, project };
  if (env.CI) throw new Problem("Set MOTHTRAP_URL and MOTHTRAP_TOKEN in the env of this build.");
  if (!url) throw new Problem(`There is no login. Run: ${LOGIN}`);
  if (token)
    throw new Problem(
      `.mothtrap.json has the URL ${url}, and ${loginUrl ? `your login is for ${loginUrl}` : "you have no login for it"}. To send your token there, set MOTHTRAP_URL=${url}.`,
    );
  if (loginUrl === url && login.token) return { url, token: login.token, login: true, project };
  throw new Problem(
    `${login.token ? `Your login is for ${loginUrl}, and this app uses ${url}` : "There is no login"}. Run: ${LOGIN} --url ${url}`,
  );
}
