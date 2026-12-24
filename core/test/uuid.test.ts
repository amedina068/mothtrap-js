import { webcrypto } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { runtime } from "../src/runtime";
import { uuid } from "../src/uuid";

const FORM = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
afterEach(() => {
  vi.unstubAllGlobals();
  delete runtime.crypto;
});
const ids = () => {
  const list = Array.from({ length: 1000 }, uuid);
  for (const id of list) expect(id).toMatch(FORM);
  expect(new Set(list).size).toBe(1000);
};

test("Node 18 has no global crypto, so the id comes from the crypto of the runtime", () => {
  vi.stubGlobal("crypto", undefined);
  const random = vi.spyOn(Math, "random");
  runtime.crypto = webcrypto as unknown as Crypto;
  ids();
  expect(random).not.toHaveBeenCalled();
});
test("a page with no HTTPS has no randomUUID", () => {
  vi.stubGlobal("crypto", {
    getRandomValues: (list: Uint8Array<ArrayBuffer>) => webcrypto.getRandomValues(list),
  });
  ids();
});
test("with no crypto at all, the event still has an id", () => {
  vi.stubGlobal("crypto", undefined);
  ids();
});

test.each([
  ["{}", {}],
  ["with subtle only", { subtle: {} }],
  ["with null", { getRandomValues: null, randomUUID: null }],
  [
    "that throws",
    {
      getRandomValues: () => {
        throw new Error("no");
      },
      randomUUID: () => {
        throw new Error("no");
      },
    },
  ],
])("a crypto %s never loses the event", (_, crypto) => {
  vi.stubGlobal("crypto", crypto);
  ids();
});
test("a global crypto that throws never loses the event", () => {
  const own = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    get: () => {
      throw new Error("no");
    },
  });
  try {
    ids();
  } finally {
    if (own) Object.defineProperty(globalThis, "crypto", own);
    else delete (globalThis as { crypto?: unknown }).crypto;
  }
});
