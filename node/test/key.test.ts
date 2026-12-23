// The key of the project is a secret. It must not go into a log line.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { init } from "../src/index";
import { KEYS } from "./helpers";

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the key", () => {
  const secret = KEYS.server;
  test.each(["\n", " ", "\t", "\u0000", "\u00e9", "\ud800"])(
    "a key with a bad character (%j) turns the SDK off with one line that does not show it",
    async (bad) => {
      const lines = [error, warn].map((spy) => spy.mockClear());
      const fetch = vi.fn();
      const key = `${secret.slice(0, 20)}${bad}${secret.slice(20)}`;
      const client = init({ url: "https://errors.example.com", key, fetch });
      client?.captureMessage("x");
      await client?.flush(100);
      const all = lines.flatMap((spy) => spy.mock.calls.flat().map(String));
      expect(all).toHaveLength(1);
      expect(all[0]).toMatch(/^\[mothtrap\] The key/);
      expect(all[0]).not.toContain(secret.slice(0, 12));
      expect(fetch).not.toHaveBeenCalled();
      await client?.close(0);
    },
  );

  test("the key in the text of an error does not go into a log line", async () => {
    const client = init({
      url: "https://errors.example.com",
      key: secret,
      beforeSend: () => {
        throw new Error(`bad header Bearer ${secret}`);
      },
    });
    client!.captureMessage("x");
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain("Bearer [Filtered]");
    await client!.close(0);
  });
});
