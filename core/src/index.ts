// The code that @mothtrap/browser and @mothtrap/node share. This package is
// private. Each SDK bundles it into its own build, so it is never on npm.
export { BaseClient, compact, iso, matches } from "./client";
export { hideKey, keyProblem } from "./key";
export { forkScope, newScope, type Scope } from "./scope";
export {
  bareUrl,
  byteLength,
  cutString,
  isSensitiveKey,
  isSensitiveParam,
  isUrl,
  normalize,
  normalizeMap,
  safeText,
} from "./serialize";
export { parseStack, toExceptions } from "./stack";
export {
  type Answer,
  answerHeader,
  atLeast,
  BATCH_DELAY_MS,
  type Body,
  fetchSend,
  type Item,
  later,
  MAX_ANSWER_BYTES,
  type Result,
  retryAfterSeconds,
  type Send,
  sizeOf,
  Transport,
  type TransportOptions,
} from "./transport";
export type * from "./types";
export { uuid } from "./uuid";
