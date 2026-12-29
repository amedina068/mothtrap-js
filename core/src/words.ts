// The sensitive words of a key. The browser build has only this rule. In Node, the folder scrub has
// the rules for the keys, and this rule finds a sensitive word in a body that is only text.

// The words of the server PII rule 3, and more. A key that contains one is
// sensitive. A short word is also in normal words, for example "compass", so the
// key must end with it. "ssn" and "dsn" are in "classname" and "kidsname". There a
// vowel follows, so they are sensitive at the start of a part, or with no vowel.
const SENSITIVE =
  /pass_?(w(or)?d|phrase|code)|pwd|secret|token|(api|access|private|encryption|license)_?key|auth|bearer|jwt|contrase|credential|cookie|sess(ion|id)|[cx]srf|credit_?card|c(ard|c)_?number|cv[cv]|[ds]sn(url|enc|id|[^aeiou]|$)|signature|(access|otp|security|verification|recovery)_?code|(^|[^a-z])([ds]sn|(o_?tp|p_?in|s_?id|sig)([^a-z]|$)|(db)?pass$)|^clave$/m;

// Usual words that contain a sensitive word. The other part of the key can still
// be sensitive, for example in authorsecret. A short secret word is sensitive only
// at a gap, so author with one after it is not a usual word, for example authorspin.
const USUAL =
  /author(?!i[sz]|.{0,6}(otp|pin|sid|sig|pass|clave))|(token|session)s?_?(count|limit|lifetime|minutes|seconds)(?=]|$)|boarding_pass$/gm;

// More usual words. The browser has no space for them. An "s" that starts a secret
// word is not a plural, for example in possessionsecret.
const MORE_USUAL =
  /(authentic(ity)?(?!a)|possession(s(?!e|i[dg]|sn))?|secretar(y|ies|iats?|ias?|ios?)(?![a-z])|(?<![a-z])assess(?=id(?![a-z])))(?!.{0,4}clave)/gm;

// The words of a key, in two lines. The two lines have userPin and user-pin as
// user_pin. Only the first line splits an acronym from the next word, so DBPass
// is db_pass there. The second line keeps the plural of an acronym, for example
// SSNs. A key is sensitive when one of its lines is sensitive.
export const words = (key: string): string =>
  [/[a-z\d](?=[A-Z])|[A-Z](?=[A-Z][a-z])/g, /[a-z](?=[A-Z])/g]
    .map((end) => key.replace(end, "$&_").replace(/[- ]/g, "_").toLowerCase())
    .join("\n");

/** True for a name with a sensitive word. The name has the form of `words`. */
export const isSensitive = (name: string): boolean => SENSITIVE.test(name.replace(USUAL, "*"));

/** True for a text that has a sensitive word. Only for Node. */
export const hasSensitiveWord = (text: string): boolean =>
  isSensitive(words(text).replace(MORE_USUAL, "*"));
