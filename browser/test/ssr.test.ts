// @vitest-environment node
import { expect, test, vi } from "vitest";

test("the import and init touch no window on a server", async () => {
  expect(typeof window).toBe("undefined");
  const Mothtrap = await import("../src/index");
  expect(
    Mothtrap.init({
      url: "https://errors.example.com",
      key: "mtp_fedcba9876543210fedcba9876543210",
    }),
  ).toBeUndefined();
  expect(Mothtrap.captureException(new Error("x"))).toBeUndefined();
  expect(await Mothtrap.flush()).toBe(true);
});

test("in a worker, init writes one line and sends nothing", async () => {
  const Mothtrap = await import("../src/index");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("importScripts", () => {});
  const options = {
    url: "https://errors.example.com",
    key: "mtp_fedcba9876543210fedcba9876543210",
  };
  expect(Mothtrap.init({ ...options, enabled: false })).toBeUndefined();
  expect(warn).not.toHaveBeenCalled();
  expect(Mothtrap.init(options)).toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]![0]).toContain("does not run in a worker");
  vi.unstubAllGlobals();
});
