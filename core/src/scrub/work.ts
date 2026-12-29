// The rules of this folder are the PII rules of the server (its folder scrub). Only the Node build
// has them, because the browser build has a size limit. The test filter-cases.test.ts of
// @mothtrap/node runs the cases of the server.

export const FILTERED = "[Filtered]";
export const TRUNCATED = "[Truncated]";

/** The work of the rules for one event. See `withBudget`. */
let budget = Number.POSITIVE_INFINITY;

/**
 * Runs the function with a limit of the characters that the rules read, for all its texts together.
 * After the limit, a text becomes "[Truncated]", because no rule read it. A budget in another one is a
 * part of it. The function is synchronous, so no other event uses the budget.
 */
export function withBudget<T>(characters: number, run: () => T): T {
  const before = budget;
  const given = Math.min(before, characters);
  budget = given;
  try {
    return run();
  } finally {
    // The last text can be longer than the rest of the budget.
    budget = before - Math.min(given, given - budget);
  }
}

/** The same, but the characters are not a part of the budget around it. */
export function withOwnBudget<T>(characters: number, run: () => T): T {
  const before = budget;
  budget = characters;
  try {
    return run();
  } finally {
    budget = before;
  }
}

/** Counts the characters that a rule reads. It returns false when the budget has an end. */
export function spend(characters: number): boolean {
  if (budget <= 0) return false;
  budget -= characters;
  return true;
}

export const isSpent = (): boolean => budget <= 0;

/** A rule that fails never costs the event, and its text never goes out. */
export function safely<T>(run: () => T): T | string {
  try {
    return run();
  } catch {
    return FILTERED;
  }
}

/** A test for one character code. After the end of a text, the code is -1. */
export type Test = (code: number) => boolean;

export function oneOf(chars: string): Test {
  const table = new Uint8Array(128);
  for (const char of chars) table[char.charCodeAt(0)] = 1;
  return (code) => code >= 0 && code < 128 && table[code] === 1;
}

export const isDigit: Test = (code) => code >= 48 && code <= 57;
export const isLetter: Test = (code) => (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
export const isWord: Test = (code) => isLetter(code) || isDigit(code);
export const isSpace: Test = (code) => code === 32 || (code >= 9 && code <= 13 && code !== 11);

/** How many times the searches can read a text. A usual text needs 5 or fewer. */
const MAX_READS = 16;
/** The characters that the searches can read in each text, also in a short one. */
const FREE = 1024;

/**
 * A text with the count of the characters that the searches read. The text can come from unknown
 * people. A rule that starts a search at each key can read the same characters many times. After
 * the limit, each search ends at once, and the rule filters the rest of the text.
 */
export class Source {
  readonly length: number;
  private readonly work: { read: number; limit: number };

  constructor(
    readonly text: string,
    length: number = text.length,
    work?: { read: number; limit: number },
  ) {
    this.length = length;
    this.work = work ?? { read: 0, limit: text.length * MAX_READS + FREE };
  }

  /** The same text, with an end at this index. */
  before(end: number): Source {
    return new Source(this.text, end, this.work);
  }

  get over(): boolean {
    return this.work.read > this.work.limit;
  }

  count(characters: number): void {
    this.work.read += characters;
  }

  at(index: number): string {
    return index >= 0 && index < this.length ? this.text.charAt(index) : "";
  }

  code(index: number): number {
    return index >= 0 && index < this.length ? this.text.charCodeAt(index) : -1;
  }

  /** The count of characters from `start` that match. */
  run(start: number, matches: Test): number {
    if (this.over) return Math.max(this.length - start, 0);
    let index = start;
    while (index < this.length && matches(this.text.charCodeAt(index))) index++;
    this.count(index - start);
    return index - start;
  }

  /** The count of characters before `end`, and not before `start`, that match. */
  back(start: number, end: number, matches: Test): number {
    if (this.over) return 0;
    let index = end;
    while (index > start && matches(this.text.charCodeAt(index - 1))) index--;
    this.count(end - index);
    return end - index;
  }

  /** The first index from `start`, and before `end`, that matches, or -1. */
  find(start: number, end: number, matches: Test): number {
    if (this.over) return -1;
    const last = Math.min(end, this.length);
    let index = start;
    while (index < last && !matches(this.text.charCodeAt(index))) index++;
    this.count(Math.max(index - start, 0));
    return index < last ? index : -1;
  }

  /** The last index before `end`, and not before `start`, that matches, or -1. */
  findBack(start: number, end: number, matches: Test): number {
    const back = this.back(start, end, (code) => !matches(code));
    // A walk over adjacent quotes finds each one at a distance of 0, so the character counts.
    this.count(1);
    return back < end - start && !this.over ? end - back - 1 : -1;
  }
}

/** The changes of one rule to a text, in the order of the text. */
export class Edits {
  private out = "";
  private copied = 0;

  constructor(private readonly text: string) {}

  replace(start: number, end: number, by: string = FILTERED): void {
    this.out += this.text.slice(this.copied, start) + by;
    this.copied = end;
  }

  finish(): string {
    return this.copied ? this.out + this.text.slice(this.copied) : this.text;
  }
}

/** The most levels of a JSON text. A walk over more levels can fill the stack. */
const MAX_LEVELS = 128;

/** The value of a JSON text, or undefined. JSON has no undefined. */
export function parse(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return hasLevels(value, MAX_LEVELS) ? undefined : value;
  } catch {
    return undefined;
  }
}

// True for a value with more levels than the count.
const hasLevels = (value: unknown, count: number): boolean =>
  !!value &&
  typeof value === "object" &&
  (!count || Object.values(value).some((item) => hasLevels(item, count - 1)));
