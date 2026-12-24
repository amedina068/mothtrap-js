// Sends one request with node:http or node:https.
//
// The global fetch of Node keeps the process alive until the server answers,
// and reads a body with no limit. With node:http, the SDK can unref the
// socket, limit the time of the connection and close it at any time.

import * as dns from "node:dns";
import { readFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import type { LookupFunction, Socket } from "node:net";
import { type Answer, later, MAX_ANSWER_BYTES, type Send } from "@mothtrap/core";

/** The time limit of the DNS lookup and the TCP connection. They keep the process alive. */
const CONNECT_MS = 1500;
const DNS_MS = 1000;
const tooSlow = () => Object.assign(new Error("The connection timed out."), { code: "ETIMEDOUT" });

/** True when /etc/hosts has the host. Then no DNS server is necessary. */
function inHostsFile(host: string): boolean {
  try {
    return readFileSync("/etc/hosts", "utf8").toLowerCase().split(/\s+/).includes(host);
  } catch {
    return false;
  }
}

// dns.lookup, after a test that the DNS server answers. dns.lookup runs on a
// thread of libuv. With a dead DNS server, it holds the thread for 5 seconds
// or more, the lookups of the app wait for it, and process.exit() too. Nothing
// can stop it. A Resolver uses no thread, and the SDK can stop it. The SDK
// does not use its addresses, because it does not read /etc/hosts.
export const lookup: LookupFunction = (host, options, callback) => {
  const name = host.toLowerCase();
  const find = () => dns.lookup(host, options, callback);
  if (/(^|\.)localhost\.?$/.test(name)) {
    find();
    return;
  }
  const resolver = new dns.Resolver({ timeout: DNS_MS, tries: 1 });
  const timer = later(() => resolver.cancel(), DNS_MS);
  resolver.resolve4(host, (error) => {
    clearTimeout(timer);
    // Each other error is an answer: the lookup is fast.
    const dead = error?.code === "ETIMEOUT" || error?.code === "ECANCELLED";
    if (dead && !inHostsFile(name)) callback(error, "", 4);
    else find();
  });
};

/** The answer that the transport reads. */
function toAnswer(response: http.IncomingMessage): Answer {
  return {
    status: response.statusCode ?? 0,
    header: (name) => {
      const value = response.headers[name];
      return Array.isArray(value) ? value.join(",") : value;
    },
    text: () =>
      new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          chunks.push(chunk);
          if (size <= MAX_ANSWER_BYTES) return;
          resolve("");
          response.destroy();
        });
        response.on("end", () => resolve(Buffer.concat(chunks).toString()));
        // After the end, this does nothing.
        response.on("close", () => reject(new Error("The server closed the connection.")));
      }),
  };
}

/** A sender for the transport. It follows no redirect. */
export function httpSend(endpoint: string): Send {
  const { Agent, request, globalAgent } = endpoint.startsWith("https:") ? https : http;
  // The proxy of NODE_USE_ENV_PROXY, from Node 24.
  const { proxyEnv } = (globalAgent as { options?: { proxyEnv?: unknown } }).options ?? {};
  const agent = new Agent((proxyEnv ? { proxyEnv } : {}) as http.AgentOptions);
  // A request has no socket until the proxy opened the tunnel. Only the agent
  // knows the socket before. Without it, a proxy that does not answer, or that
  // answers 504, keeps the process alive for ever.
  const { createConnection } = agent as unknown as Record<string, (...args: unknown[]) => Socket>;
  let opened: Socket | undefined;
  Object.assign(agent, {
    createConnection: (...args: unknown[]) => {
      opened = createConnection!.apply(agent, args);
      return opened;
    },
  });
  return (body, headers, signal) =>
    new Promise((resolve, reject) => {
      opened = undefined;
      const req = request(endpoint, { method: "POST", agent, headers, lookup });
      const connection = opened as Socket | undefined;
      // A request never keeps the process alive.
      connection?.unref();
      const end = (error?: Error) => {
        req.destroy(error);
        connection?.destroy();
        reject(error);
      };
      const timer = later(() => end(tooSlow()), CONNECT_MS);
      signal.addEventListener("abort", () => end(), { once: true });
      if (signal.aborted) end();
      req.on("socket", (socket) => {
        socket.unref();
        if (socket.connecting) socket.once("connect", () => clearTimeout(timer));
        else clearTimeout(timer);
      });
      req.on("response", (response) => {
        resolve(toAnswer(response));
      });
      req.on("error", reject);
      req.on("close", () => {
        clearTimeout(timer);
        reject(new Error("The server closed the connection."));
      });
      req.end(body as string | Uint8Array);
    });
}
