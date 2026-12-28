// The rules for a text. Only the Node build has them. The browser build has a size limit, so there
// only the server applies these rules. See scrub/work.ts.

import { defaultRule, type KeyRule, sendAll } from "./serialize";

export { hideUserInfo } from "./scrub/user-info";

/**
 * The text with [Filtered] in the place of each secret, each card number and the value of each
 * sensitive key. With `isId`, a card number stays: the digits of an id can pass the check of a card
 * number.
 */
export function hideSecrets(text: string, rule: KeyRule = defaultRule, isId = false): string {
  const { rules } = rule;
  return rules ? (isId ? rules.with({ isId }) : rules).text(text) : text;
}

// The characters that cleanText reads.
export const MAX_CLEAN = 16_384;

// The text of an error or of a message, before its cut to 8,192 characters.
export const cleanText = (text: string, rule?: KeyRule): string =>
  rule === sendAll ? text : hideSecrets(text.slice(0, MAX_CLEAN), rule);
