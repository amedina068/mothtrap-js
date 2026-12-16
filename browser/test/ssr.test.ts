// @vitest-environment node
import { expect, test } from "vitest";

test("the import and init touch no window on a server", async () => {
  expect(typeof window).toBe("undefined");
  const Rustybar = await import("../src/index");
  expect(
    Rustybar.init({
      url: "https://errors.example.com",
      key: "rbp_fedcba9876543210fedcba9876543210",
    }),
  ).toBeUndefined();
  expect(Rustybar.captureException(new Error("x"))).toBeUndefined();
  expect(await Rustybar.flush()).toBe(true);
});
