import type { LookupFunction } from "node:net";
import { beforeEach, describe, expect, test, vi } from "vitest";

const system = vi.fn((_host: string, _options: object, callback: (...a: unknown[]) => void) =>
  callback(null, "192.0.2.1", 4),
);
const query = vi.fn();
const cancel = vi.fn();

const hosts = vi.fn(() => "127.0.0.1 localhost\n192.0.2.1\tErrors.internal errors # Mothtrap\n");

vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  readFileSync: hosts,
}));

vi.mock("node:dns", async (original) => ({
  ...(await original<typeof import("node:dns")>()),
  lookup: system,
  Resolver: class {
    resolve4 = query;
    cancel = cancel;
  },
}));

const { lookup } = await import("../src/send");
const find = (host: string) =>
  new Promise<unknown>((resolve) => {
    (lookup as LookupFunction)(host, {}, (error, address) => resolve(error?.code ?? address));
  });

beforeEach(() => vi.clearAllMocks());

describe("the DNS lookup", () => {
  test("with a dead DNS server, the SDK uses no thread of dns.lookup", async () => {
    query.mockImplementation((_host, done) => done({ code: "ETIMEOUT" }));
    expect(await find("errors.example.com")).toBe("ETIMEOUT");
    expect(system).not.toHaveBeenCalled();
  });

  test("the SDK stops a query that has no answer", async () => {
    vi.useFakeTimers();
    let done: (error: object) => void = () => {};
    query.mockImplementation((_host, callback) => {
      done = callback;
    });
    cancel.mockImplementation(() => done({ code: "ECANCELLED" }));
    const result = find("errors.example.com");
    await vi.advanceTimersByTimeAsync(2000);
    vi.useRealTimers();
    expect(await result).toBe("ECANCELLED");
    expect(system).not.toHaveBeenCalled();
  });

  test("with a DNS server that answers, dns.lookup gives the address", async () => {
    for (const error of [null, { code: "ENOTFOUND" }, { code: "ENODATA" }]) {
      query.mockImplementation((_host, done) => done(error));
      expect(await find("mothtrap")).toBe("192.0.2.1");
    }
    expect(system).toHaveBeenCalledTimes(3);
  });

  test("with a dead DNS server, a host of /etc/hosts still works", async () => {
    query.mockImplementation((_host, done) => done({ code: "ETIMEOUT" }));
    expect(await find("errors.INTERNAL")).toBe("192.0.2.1");
    expect(system).toHaveBeenCalledTimes(1);
    expect(await find("internal")).toBe("ETIMEOUT");
    hosts.mockImplementationOnce(() => {
      throw new Error("no file");
    });
    expect(await find("errors.internal")).toBe("ETIMEOUT");
    expect(system).toHaveBeenCalledTimes(1);
  });

  test("localhost needs no DNS server", async () => {
    expect(await find("localhost")).toBe("192.0.2.1");
    expect(query).not.toHaveBeenCalled();
  });
});
