// The rules for a text. Only the Node build has them. The browser build has a size limit, so there
// only the server applies these rules. See scrub/work.ts.

import { safely } from "./scrub/work";
import { defaultRule, type KeyRule, sendAll } from "./serialize";

export { hideUserInfo } from "./scrub/user-info";

/**
 * The text with [Filtered] in the place of each secret, each card number and the value of each
 * sensitive key. With `isId`, a card number stays: the digits of an id can pass the check of a card
 * number.
 */
export function hideSecrets(
  text: string,
  { rules }: KeyRule = defaultRule,
  isId: boolean = false,
  cutAt: number = 0,
): string {
  return rules ? safely(() => rules.with({ isId, cutAt }).text(text)) : text;
}

// The characters that cleanText reads.
export const MAX_CLEAN = 16_384;

/**
 * The text of an error, of a message or of the user, before its cut to 8,192 characters or fewer. It
 * reads at most `max` characters.
 */
export function cleanText(
  text: string,
  rule?: KeyRule,
  isId: boolean = false,
  max: number = MAX_CLEAN,
): string {
  if (rule === sendAll) return text;
  return hideSecrets(text.slice(0, max), rule, isId, text.length > max ? max : 0);
}
