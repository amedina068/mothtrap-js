// The code that @mothtrap/browser and @mothtrap/node share. This package is
// private. Each SDK bundles it into its own build, so it is never on npm.
export { BaseClient, compact, iso, matches } from "./client";
export { forkScope, newScope, type Scope } from "./scope";
export { byteLength, cutString, isSensitiveKey, normalize, normalizeMap } from "./serialize";
export { parseStack, toExceptions } from "./stack";
export {
  answerHeader,
  type Body,
  errorCode,
  type Item,
  retryAfterSeconds,
  Transport,
  type TransportOptions,
} from "./transport";
export type * from "./types";
export { uuid } from "./uuid";
