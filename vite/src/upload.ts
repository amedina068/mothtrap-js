import { createHash, randomUUID } from "node:crypto";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { LOGIN, Problem, type Settings } from "./settings";
import { PLUGIN_VERSION } from "./version";

export interface MapFile {
  /** The path of the JavaScript file in the output folder, for example `assets/app-3f9c2a1b.js`. */
  file: string;
  debugId: string;
  /** The JSON of the map. */
  content: Buffer;
}

export interface Uploaded {
  sent: number;
  /** The maps that the server had before this build. */
  known: number;
  /** The maps that did not go. The others are on the server. */
  refused?: number;
  /** The first of these maps, and what to do. */
  reason?: string;
}

/** The limits of one build, in milliseconds. */
export interface Limits {
  /** The first answer of the server. */
  first: number;
  /** The time with no byte in or out. A slow upload that moves can continue. */
  idle: number;
  /** All the requests of one build. */
  total: number;
}

export const LIMITS: Limits = { first: 5_000, idle: 30_000, total: 300_000 };

/** The limits of the server for one request. */
const MAX_FILES = 20;
const MAX_MIB = 48;
const MAX_BYTES = MAX_MIB * 1024 * 1024;
const MAX_IDS = 1000;
/** No answer of the API is larger. */
const MAX_ANSWER = 4 * 1024 * 1024;

const AGAIN = "To upload the maps, run the build again.";

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: any;
}

interface Form {
  type: string;
  parts: Buffer[];
}

/**
 * Sends the maps that the server does not have. A map that the server refuses does not stop the
 * others. All the other errors stop the upload, and throw a `Problem` with the reason.
 */
export async function upload(
  maps: MapFile[],
  prefix: (folder: string) => string,
  settings: Settings,
  limits: Limits = LIMITS,
): Promise<Uploaded> {
  const api = new Api(settings, limits);
  const me = await api.send("GET", "/me", undefined, limits.first);
  if (me.status !== 200 || !me.body?.data?.server)
    throw me.status === 200 || me.status === 404
      ? new Problem(`${settings.url} is not a Mothtrap server. Correct the URL.`)
      : api.problem(me);

  api.version = String(me.body.data.server.version ?? "");
  const project = settings.project ?? (await api.onlyProject());
  const path = `/projects/${encodeURIComponent(project)}`;
  const missing = await api.missing(path, project, maps);
  const wanted = maps.filter((map) => missing.has(map.debugId));
  let sent = 0;
  let refused = 0;
  let reason: string | undefined;
  const refuse = ({ file }: MapFile, why: string) => {
    refused++;
    reason ??= `The first one is ${file}.map. ${why}`;
  };
  const sendGroup = async (folder: string, group: MapFile[]): Promise<void> => {
    const answer = await api.send("POST", `${path}/source-maps`, form(prefix(folder), group));
    if (answer.status === 201) sent += group.length;
    else if (answer.status !== 413 && answer.status !== 422) throw api.problem(answer);
    else if (group.length === 1) refuse(group[0]!, api.problem(answer).message);
    // One bad map is enough to refuse the group.
    else for (const map of group) await sendGroup(folder, [map]);
  };
  try {
    const small = wanted.filter((map) => {
      if (map.content.length <= MAX_BYTES) return true;
      refuse(map, `It is larger than ${MAX_MIB} MiB.`);
      return false;
    });
    for (const [folder, group] of groups(small)) await sendGroup(folder, group);
  } catch (error) {
    if (!sent || !(error instanceof Problem)) throw error;
    throw new Problem(`${error.message} ${sent} of ${wanted.length} maps are on the server.`);
  }
  const known = maps.length - wanted.length;
  return reason ? { sent, known, refused, reason } : { sent, known };
}

class Api {
  /** The version of the server, for example `0.12.0`. */
  version = "";
  private readonly end: number;

  constructor(
    private readonly settings: Settings,
    private readonly limits: Limits,
  ) {
    this.end = Date.now() + limits.total;
  }

  async missing(path: string, project: string, maps: MapFile[]): Promise<Set<string>> {
    const missing = new Set<string>();
    for (let at = 0; at < maps.length; at += MAX_IDS) {
      const body = {
        maps: maps.slice(at, at + MAX_IDS).map(({ debugId, content }) => ({
          debug_id: debugId,
          sha256: createHash("sha256").update(content).digest("hex"),
        })),
      };
      const answer = await this.send("POST", `${path}/source-maps/missing`, body);
      // An old server has no such route. An unknown project gives the same answer.
      if (answer.status === 404 || answer.status === 405) throw await this.notFound(path, project);
      if (answer.status !== 200 || !Array.isArray(answer.body?.data?.missing))
        throw this.problem(answer);
      for (const id of answer.body.data.missing) missing.add(id);
    }
    return missing;
  }

  /** The id of the project when the token sees only one. */
  async onlyProject(): Promise<string> {
    const answer = await this.send("GET", "/projects?per_page=100");
    if (answer.status !== 200 || !Array.isArray(answer.body?.data)) throw this.problem(answer);
    const projects: { id: number; slug: string }[] = answer.body.data;
    if (projects.length === 1) return String(projects[0]!.id);
    if (!projects.length) throw new Problem("Your login sees no project. Make a project first.");
    throw new Problem(
      `Set the project in .mothtrap.json, for example {"project": "${projects[0]!.slug}"}. Your projects: ${slugs(projects)}.`,
    );
  }

  private async notFound(path: string, project: string): Promise<Problem> {
    const [major = 0, minor = 0] = this.version.split(".").map(Number);
    const old = !(major > 0 || minor >= 12);
    if (old && (await this.send("GET", path)).status !== 404)
      return new Problem("The Mothtrap server is too old. Update it to 0.12.0 or later.");
    const list = await this.send("GET", "/projects?per_page=100");
    const projects = Array.isArray(list.body?.data) ? list.body.data : [];
    const others = projects.length ? ` Your projects: ${slugs(projects)}.` : "";
    return new Problem(`Your login sees no project "${project}".${others}`);
  }

  /** The reason and the action for an answer that is not a success. */
  problem({ status, headers, body }: Answer): Problem {
    const { url, login } = this.settings;
    const reason = firstError(body);
    if (status === 401)
      return new Problem(
        `${url} refused the API token. ${login ? `Run: ${LOGIN} --url ${url}` : "Put a new token in MOTHTRAP_TOKEN."}`,
      );
    if (status === 403)
      return new Problem(
        `The API token cannot upload source maps. It needs the ability releases:write${reason ? ` (${reason})` : ""}.`,
      );
    if (status === 413)
      return new Problem(
        "The proxy of the Mothtrap server refused its size. Set the body limit of the proxy to 50 MiB.",
      );
    if (status >= 300 && status < 400)
      return new Problem(
        `${url} sends to another address${headers.location ? ` (${headers.location.slice(0, 200)})` : ""}. Set MOTHTRAP_URL to the final address.`,
      );
    if ((status === 409 || status === 422) && reason)
      return new Problem(`The answer of the Mothtrap server: ${reason}`);
    return new Problem(`${url} answered HTTP ${status}. ${AGAIN}`);
  }

  /** Sends one request. It follows no redirect, so the token goes only to the server. */
  send(
    method: string,
    path: string,
    body?: object | Form,
    limit: number = this.end - Date.now(),
  ): Promise<Answer> {
    const { url, token } = this.settings;
    const parts =
      body === undefined
        ? []
        : "parts" in body
          ? (body as Form).parts
          : [Buffer.from(JSON.stringify(body))];
    const type = body && "type" in body ? (body as Form).type : "application/json";
    const send = url.startsWith("https:") ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const fail = (reason: string) => {
        clearTimeout(timer);
        reject(new Problem(`${url} ${reason}. ${AGAIN}`));
        request.destroy();
      };
      const request = send(
        `${url}/api/v1${path}`,
        {
          method,
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
            "User-Agent": `mothtrap-vite/${PLUGIN_VERSION}`,
            ...(parts.length && {
              "Content-Type": type,
              "Content-Length": parts.reduce((sum, part) => sum + part.length, 0),
            }),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_ANSWER) fail("sent an answer that is too large");
            else chunks.push(chunk);
          });
          response.on("error", () => fail("closed the connection"));
          response.on("end", () => {
            clearTimeout(timer);
            let parsed: unknown;
            try {
              parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            } catch {}
            resolve({ status: response.statusCode ?? 0, headers: response.headers, body: parsed });
          });
        },
      );
      const timer = setTimeout(() => fail("did not answer in time"), Math.max(limit, 0));
      request.setTimeout(this.limits.idle, () => fail("does not answer"));
      request.on("error", (error: NodeJS.ErrnoException) =>
        fail(`is not available (${error.code ?? "network error"})`),
      );
      Readable.from(pieces(parts)).pipe(request);
    });
  }
}

/** The size of one write to the network. */
const PIECE = 64 * 1024;

/**
 * The body in small pieces. Windows tells the progress of a write only at its end, so one large
 * write on a slow connection looks like no progress.
 */
function* pieces(parts: Buffer[]): Generator<Buffer> {
  for (const part of parts)
    for (let at = 0; at < part.length; at += PIECE) yield part.subarray(at, at + PIECE);
}

const slugs = (projects: { slug: string }[]): string => {
  const names = projects.slice(0, 10).map(({ slug }) => slug);
  return names.join(", ") + (projects.length > names.length ? " and more" : "");
};

/** The first text of a validation error, else the message of the answer. */
function firstError(body: any): string | undefined {
  const [first] = Object.values(body?.errors ?? {}).flat();
  const reason = first ?? body?.message;
  return typeof reason === "string" ? reason.slice(0, 300) : undefined;
}

/** The maps of one folder, in groups that the server accepts. */
function* groups(maps: MapFile[]): Generator<[folder: string, group: MapFile[]]> {
  const folders = new Map<string, MapFile[]>();
  for (const map of maps) {
    const folder = map.file.slice(0, map.file.lastIndexOf("/") + 1);
    folders.set(folder, [...(folders.get(folder) ?? []), map]);
  }
  for (const [folder, files] of folders) {
    let group: MapFile[] = [];
    let bytes = 0;
    for (const map of files) {
      if (group.length && (group.length === MAX_FILES || bytes + map.content.length > MAX_BYTES)) {
        yield [folder, group];
        group = [];
        bytes = 0;
      }
      group.push(map);
      bytes += map.content.length;
    }
    yield [folder, group];
  }
}

/** The form of the upload. It has no release, because each map has a debug id. */
function form(prefix: string, maps: MapFile[]): Form {
  const boundary = `mothtrap-${randomUUID()}`;
  const field = (head: string) => Buffer.from(`--${boundary}\r\nContent-Disposition: ${head}`);
  const parts: Buffer[] = [field(`form-data; name="url_prefix"\r\n\r\n${prefix}\r\n`)];
  for (const { file, content } of maps) {
    const name = `${file.slice(file.lastIndexOf("/") + 1)}.map`.replace(/["\r\n]/g, encodeURI);
    parts.push(
      field(
        `form-data; name="files[]"; filename="${name}"\r\nContent-Type: application/json\r\n\r\n`,
      ),
      content,
      Buffer.from("\r\n"),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { type: `multipart/form-data; boundary=${boundary}`, parts };
}
