import { readFileSync } from "node:fs";
import * as browser from "@mothtrap/browser";
import { expect, test } from "vitest";
import * as react from "../src/index";

test("the package exports each name of @mothtrap/browser", () => {
  expect(Object.keys(react)).toEqual(expect.arrayContaining(Object.keys(browser)));
});

test("a Next.js server component can import the package", () => {
  const source = readFileSync(`${process.cwd()}/src/index.ts`, "utf8");
  expect(source.startsWith('"use client";')).toBe(true);
  // Next.js refuses this form in a "use client" file.
  expect(source).not.toMatch(/^export \* from/m);
});
