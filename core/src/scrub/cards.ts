// The numbers of cards.

import { Edits, isDigit, isWord } from "./work";

const SHORTEST = 13;
const LONGEST = 19;

const ALL = [13, 14, 15, 16, 17, 18, 19];
const DINERS = [14, 16, 17, 18, 19];
// The first digits of the card brands, as the first and the last number of a range of 4 digits, with
// the lengths of the brand.
const BRANDS: [from: number, to: number, lengths: number[]][] = [
  // Visa.
  [4000, 4999, [13, 16, 18, 19]],
  // Mastercard.
  [5100, 5599, [16]],
  [2221, 2720, [16]],
  // American Express.
  [3400, 3499, [15]],
  [3700, 3799, [15]],
  // Diners Club.
  [3000, 3059, DINERS],
  [3095, 3095, DINERS],
  [3600, 3699, DINERS],
  [3800, 3999, DINERS],
  // JCB.
  [3528, 3589, [16, 17, 18, 19]],
  // Maestro, Elo, Verve, Carnet and RuPay.
  [5000, 5099, ALL],
  [5600, 5899, ALL],
  // Discover, UnionPay, Maestro, Hipercard, Carnet, RuPay and Troy.
  [6000, 6999, ALL],
  // Mir, Carnet, RuPay and UnionPay.
  [2200, 2205, [16, 17, 18, 19]],
  [2869, 2869, [16]],
  [8100, 8199, [16, 17, 18, 19]],
  [8200, 8299, [16]],
  // T-Union.
  [3100, 3199, [19]],
  // Uzcard, Belkart, mada, Napas, Troy, Humo and DinaCard.
  [8600, 8600, [16]],
  [9112, 9112, [16]],
  [9682, 9682, [16]],
  [9704, 9704, [16, 19]],
  [9792, 9792, [16]],
  [9860, 9860, [16]],
  [9891, 9891, [16]],
  // BC and Elcart.
  [9400, 9499, [16]],
];

// For each first 4 digits, the lengths of its brands: bit 16 is set for 16 digits.
const LENGTHS = /* @__PURE__ */ lengthsOf();

function lengthsOf(): Uint32Array {
  const table = new Uint32Array(10_000);
  for (const [from, to, lengths] of BRANDS) {
    for (let first = from; first <= to; first++) {
      for (const length of lengths) table[first]! |= 1 << length;
    }
  }
  return table;
}

/** The count of digits of an IMEI, and the most digits of a phone number (E.164). */
export const PHONE_DIGITS = 15;
// The shortest group of digits in a card number that is only a part of a run. So "10 20 30" is not a
// part of a card number.
const SHORTEST_GROUP = 3;

const UUID = /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}(?![\da-z])/iy;
const DIGITS = /\d(?:[ -]?\d){12}/;

/**
 * Filters each card number: the first digits and the length of a card brand, and a correct check
 * digit. One space or one hyphen can be between two digits. A card number starts at the start of a
 * group of digits and ends at the end of a group, so a long number stays complete. The digits of a
 * UUID also stay.
 *
 * With `isPhone`, the key of the text is `imei`, so a number of 15 digits stays. With `keepsPhones`,
 * the text is in the data of the user, so a phone number with "+" stays.
 */
export function cards(text: string, isPhone: boolean, keepsPhones: boolean): string {
  if (!DIGITS.test(text)) return text;
  const edits = new Edits(text);
  let index = 0;
  // True after a letter or a digit. No UUID starts there.
  let inWord = false;
  // True when no digit is before the group, or only one that is not a part of its run.
  let startsRun = true;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (!inWord && text[index + 8] === "-") {
      UUID.lastIndex = index;
      if (UUID.test(text)) {
        index += 36;
        continue;
      }
    }
    if (!isDigit(code)) {
      inWord = isWord(code);
      index++;
      continue;
    }
    const phone = keepsPhones && isPlus(text, index) ? phoneEnd(text, index) : 0;
    const card = phone ? 0 : cardEnd(text, index, startsRun, isPhone);
    if (card) edits.replace(index, card);
    if (phone || card) {
      index = phone || card;
      startsRun = true;
    } else {
      while (isDigit(text.charCodeAt(index))) index++;
      startsRun = nextDigit(text, index, false) < 0;
    }
    inWord = true;
  }
  return edits.finish();
}

// True when the digit at the index is after the "+" of a phone number. A "+" after a letter, a digit
// or another "+" is a space of a query, for example name=Ana+4111...
const isPlus = (text: string, index: number): boolean =>
  text[index - 1] === "+" && !/[a-z\d+\u0080-\uffff]/i.test(text.charAt(index - 2));

// The end of the phone number at the index, or 0 when the number is longer, or when a later group
// starts a card number, as in "+52 4222222222222".
function phoneEnd(text: string, start: number): number {
  let end = start;
  for (let count = 0; count <= PHONE_DIGITS; count++) {
    const at = nextDigit(text, end, count === 0);
    if (at < 0) return end;
    if (count && at > end && cardEnd(text, at, false, false)) return 0;
    end = at + 1;
  }
  return 0;
}

// The end of the longest card number that starts at the index, or 0. It reads at most 20 digits.
function cardEnd(text: string, start: number, startsRun: boolean, isPhone: boolean): number {
  let count = 0;
  let end = start;
  let group = 0;
  let hasShortGroup = false;
  let card = 0;
  let lengths = 0;
  let first = 0;
  // The sum of the check digit, and the same sum for a number with one more digit.
  let sum = 0;
  let next = 0;
  while (count < LONGEST) {
    const at = nextDigit(text, end, !count);
    if (at < 0) break;
    if (at > end) {
      hasShortGroup ||= group < SHORTEST_GROUP;
      // Only a full run can have a short group, so the rest of the digits changes nothing.
      if (hasShortGroup && !startsRun) return card;
      group = 0;
    }
    const digit = text.charCodeAt(at) - 48;
    const before = sum;
    sum = next + digit;
    next = before + (digit > 4 ? digit * 2 - 9 : digit * 2);
    count++;
    group++;
    end = at + 1;
    if (count <= 4) {
      first = first * 10 + digit;
      if (count < 4) continue;
      lengths = LENGTHS[first]!;
      if (!lengths) return 0;
    }
    if (count < SHORTEST || sum % 10 || isDigit(text.charCodeAt(end))) continue;
    if (isPhone && count === PHONE_DIGITS) continue;
    const isRun = startsRun && nextDigit(text, end, false) < 0;
    // The number of a parcel in the United States starts with 94 and has 20 or 22 digits.
    const isParcel = first >= 9400 && first <= 9499;
    const isUsual = !hasShortGroup && group >= SHORTEST_GROUP && !isParcel;
    if ((isRun || isUsual) && lengths & (1 << count)) card = end;
  }
  return card;
}

// The index of the next digit of a run, or -1. The first digit of a run has no mark before it.
function nextDigit(text: string, index: number, first: boolean): number {
  const code = text.charCodeAt(index);
  if (isDigit(code)) return index;
  // A space or a hyphen.
  return !first && (code === 32 || code === 45) && isDigit(text.charCodeAt(index + 1))
    ? index + 1
    : -1;
}
