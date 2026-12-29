// The code that @mothtrap/browser and @mothtrap/node share. This package is
// private. Each SDK bundles it into its own build, so it is never on npm.
export { BaseClient, compact, cutFrames, iso, needStack } from "./client";
export { consoleCrumb, consoleMethods, httpCrumb } from "./crumbs";
export { hideKey, keyProblem } from "./key";
export { runtime } from "./runtime";
export { forkScope, newScope, type Scope } from "./scope";
export { isJsonBody, type Rules } from "./scrub/rules";
export { safely, withBudget, withOwnBudget } from "./scrub/work";
export { hideSecrets, hideUserInfo } from "./secrets";
export {
  bareUrl,
  byteLength,
  cutString,
  hasProxy,
  isSensitiveKey,
  isUrl,
  type KeyRule,
  keyRule,
  listOf,
  normalize,
  normalizeMap,
  property,
  safeText,
  scrubbed,
  sendAll,
  textOf,
} from "./serialize";
export { attempt, doubtful, parseStack, toExceptions } from "./stack";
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
