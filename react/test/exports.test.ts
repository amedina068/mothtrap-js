import { readFileSync } from "node:fs";
import * as browser from "@mothtrap/browser";
import { expect, test } from "vitest";
import * as react from "../src/index";

test("the package exports each name of @mothtrap/browser", () => {
  // The name "initialized" is internal. Only @mothtrap/vue uses it.
  const names = Object.keys(browser).filter((name) => name !== "initialized");
  expect(Object.keys(react)).toEqual(expect.arrayContaining(names));
});

test("a Next.js server component can import the package", () => {
  const source = readFileSync(`${process.cwd()}/src/index.ts`, "utf8");
  expect(source.startsWith('"use client";')).toBe(true);
  // Next.js refuses this form in a "use client" file.
  expect(source).not.toMatch(/^export \* from/m);
});
