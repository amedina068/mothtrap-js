// The scrubber of the source lines has patterns that are fast on each input.
// A faster scrubber must not lose a secret, so these tests compare it with the
// first patterns of the SDK.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { prepareFrames, SourceReader, scrubText } from "../src/frames";

const FIRST_PATTERNS: [RegExp, string][] = [
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@]*):[^\s/@]+@/gi, "$1:[Filtered]@"],
  [/\b(?:mt|rb)[sp]_[0-9a-f]{32}\b/g, "[Filtered]"],
  [/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, "[Filtered]"],
  [/\b(bearer)\s+(?=[A-Za-z0-9._~+/=|-]*[0-9._~+/=|-])[A-Za-z0-9._~+/=|-]{8,}/gi, "$1 [Filtered]"],
];
const first = (text: string) =>
  FIRST_PATTERNS.reduce((out, [pattern, by]) => out.replace(pattern, by), text);

/** A small random generator with a seed, so each run has the same samples. */
function random(seed: number) {
  let state = seed;
  return (max: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % max;
  };
}

const KEY = "mts_0123456789abcdef0123456789abcdef";
const PARTS = [
  "eyJ",
  "eyJa",
  "eyJhbGciOi",
  ".",
  "-",
  "_",
  ":",
  "/",
  "://",
  "@",
  " ",
  "a",
  "Z9",
  "http",
].concat(["postgres", "user", "s3cr3t", "bearer", "Bearer ", "+", "=", '"', "$1", "é", KEY]);

describe("scrubText", () => {
  test("on 300,000 random lines, it hides all that the first patterns hide", () => {
    const next = random(7);
    let changed = 0;
    let more = 0;
    for (let n = 0; n < 300_000; n++) {
      const line = Array.from({ length: 1 + next(16) }, () => PARTS[next(PARTS.length)]).join("");
      const before = first(line);
      const after = scrubText(line);
      if (before !== line) changed++;
      if (after === before) continue;
      // The new URL pattern needs no scheme, so it can hide more, never less.
      more++;
      expect(first(after), line).toBe(after);
      expect(line, line).toMatch(/:\/\/[^\s/:@]*:[^\s/@]+@/);
      expect(after.replaceAll("[Filtered]", "").length, line).toBeLessThanOrEqual(
        before.replaceAll("[Filtered]", "").length,
      );
    }
    expect(changed).toBeGreaterThan(20_000);
    expect(more).toBeGreaterThan(0);
  });

  test("the secret of each sample is not in the output", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl";
    for (const [line, secret] of [
      ["postgres://app:hunter2@db/app", "hunter2"],
      ["x=redis://:hunter2@cache:6379", "hunter2"],
      ["_mongodb+srv://a.b:hunter2@x", "hunter2"],
      [`a.${jwt}`, "eyJ"],
      [`eyJx.${jwt}`, "eyJ"],
      [`${jwt}.${jwt}`, "eyJ"],
      [`x-${jwt}-y`, "eyJ"],
      ["t=eyJa.eyJb.", "eyJ"],
      [`https://user:${jwt}@host/`, "eyJ"],
      [`Bearer ${jwt}`, "eyJ"],
      [`"${KEY}"`, KEY],
    ] as const) {
      expect(scrubText(line), line).not.toContain(secret);
      expect(scrubText(line), line).toContain("[Filtered]");
    }
  });

  test("a hostile line takes a linear time", () => {
    // The time of the first patterns was quadratic: minutes for these lines. The limit is wide.
    const started = Date.now();
    for (const part of ["a.b-c+", "eyJ-", "eyJa.", "://x:", "bearer ", "a:"]) {
      scrubText(part.repeat(100_000));
    }
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

test("a secret that crosses the cut of a long line does not go out", () => {
  const folder = mkdtempSync(join(tmpdir(), "mothtrap-scrub-"));
  const file = join(folder, "long.js");
  const secrets = ["postgres://app:hunter2hunter2hunter2@db/app", KEY];
  try {
    for (const secret of secrets) {
      for (let shift = 0; shift <= secret.length; shift++) {
        writeFileSync(file, `${`x${" ".repeat(1020 - shift)}`}${secret} tail`);
        const exceptions = [
          { type: "Error", message: "x", frames: [{ abs_path: file, line: 1, in_app: true }] },
        ];
        const options = {
          projectRoot: folder,
          contextLines: 1,
          contextFrames: 10,
          inAppInclude: [],
          inAppExclude: [],
        };
        prepareFrames(exceptions, { ...options, scrub: true }, new SourceReader());
        const { context } = exceptions[0]!.frames[0] as { context?: { line?: string } };
        const line = context?.line ?? "";
        expect(line.length).toBeLessThanOrEqual(1024);
        expect(line, `${secret} ${shift}`).not.toMatch(/hunter|mts_0/);
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
