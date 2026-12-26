import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface Request {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: Buffer;
}

export interface Part {
  name: string;
  filename?: string;
  content: string;
}

/** The parts of a multipart body. */
export function partsOf({ headers, body }: Request): Part[] {
  const boundary = /boundary=(.+)$/.exec(headers["content-type"] ?? "")![1];
  return body
    .toString("utf8")
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((part) => {
      const at = part.indexOf("\r\n\r\n");
      const head = part.slice(0, at);
      return {
        name: /; name="([^"]*)"/.exec(head)![1]!,
        filename: /; filename="([^"]*)"/.exec(head)?.[1],
        content: part.slice(at + 4, -2),
      };
    });
}

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | undefined;

/** A small model of the API of Mothtrap v0.12: the login, the projects and the source maps. */
export class FakeServer {
  requests: Request[] = [];
  /** The SHA-256 of the map of each debug id. */
  stored = new Map<string, string>();
  projects = [{ id: 7, slug: "shop" }];
  version = "0.12.0";
  token = "7|abcdefghijklmnopqrstuvwxyz";
  /** Replaces the answer of a request. */
  reply: (method: string, path: string, body: Buffer) => Reply | "hang" = () => undefined;
  private server!: Server;

  async listen(): Promise<this> {
    this.server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      try {
        for await (const chunk of request) chunks.push(chunk);
      } catch {
        // The plugin stopped the request.
        return;
      }
      const path = request.url!.replace(/^\/api\/v1/, "");
      const entry = {
        method: request.method!,
        path,
        headers: request.headers,
        body: Buffer.concat(chunks),
      };
      this.requests.push(entry);
      const own = this.reply(entry.method, path, entry.body);
      if (own === "hang") return;
      const { status, body, headers } = own ?? this.answer(entry);
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(typeof body === "string" ? body : JSON.stringify(body ?? {}));
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return this;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  close(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  /** The uploads, each with its prefix and its files. */
  uploads(): { prefix: string; files: { name: string; map: any }[]; release: boolean }[] {
    return this.requests
      .filter(({ method, path }) => method === "POST" && path.endsWith("/source-maps"))
      .map((request) => {
        const parts = partsOf(request);
        return {
          prefix: parts.find(({ name }) => name === "url_prefix")!.content,
          files: parts
            .filter(({ name }) => name === "files[]")
            .map(({ filename, content }) => ({ name: filename!, map: JSON.parse(content) })),
          release: parts.some(({ name }) => name === "release"),
        };
      });
  }

  private answer(request: Request): NonNullable<Reply> {
    const { method, path, headers, body } = request;
    // The server gives one body for each 404.
    const missing = { status: 404, body: { message: "We cannot find this page." } };
    if (headers.authorization !== `Bearer ${this.token}`)
      return { status: 401, body: { message: "Unauthenticated." } };
    if (path === "/me")
      return { status: 200, body: { data: { server: { version: this.version } } } };
    if (path.startsWith("/projects?")) return { status: 200, body: { data: this.projects } };
    const [, name, rest = ""] = /^\/projects\/([^/]+)(.*)$/.exec(path) ?? [];
    const wanted = decodeURIComponent(name ?? "");
    if (!this.projects.some(({ id, slug }) => String(id) === wanted || slug === wanted))
      return missing;
    if (!rest) return { status: 200, body: { data: {} } };
    const old = this.version.startsWith("0.11.");
    if (rest === "/source-maps/missing") {
      if (old) return { status: 405, body: { message: "Method Not Allowed" } };
      const { maps } = JSON.parse(body.toString()) as {
        maps: { debug_id: string; sha256: string }[];
      };
      return {
        status: 200,
        body: {
          data: {
            missing: maps
              .filter(({ debug_id, sha256 }) => this.stored.get(debug_id) !== sha256)
              .map(({ debug_id }) => debug_id),
          },
        },
      };
    }
    if (method === "POST" && rest === "/source-maps") {
      const files = partsOf(request).filter((part) => part.name === "files[]");
      for (const { content } of files)
        this.stored.set(
          JSON.parse(content).debugId,
          createHash("sha256").update(content).digest("hex"),
        );
      return { status: 201, body: { data: { release: null, files: [] } } };
    }
    return missing;
  }
}
