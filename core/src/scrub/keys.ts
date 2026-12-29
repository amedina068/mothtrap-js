// The key rules: which key has a secret, and what the value of an unclear key tells.

import { isHost } from "./logins";
import { oneOf } from "./work";

// The words of the rules. A key that contains one of them is sensitive. "ssn" and "dsn" are also in
// usual names such as className and goods_name. There, a vowel comes after them. So they match at the
// start of a part, before "url", "enc" and "id", and before all that is not a vowel.
const WORDS =
  /password|passwd|pwd|passphrase|passcode|contrase|secret|token|auth|credential|cookie|session|sessid|csrf|xsrf|jwt|bearer|signature|cvv|(?:api|access|private|encryption|license)_?key|(?:access|security|verification)_?code|recovery_?code|otpcode|credit_?card|card_?number|(?:^|[^a-z0-9])[sd]sn|[sd]sn(?:url|enc|id|[^aeiou]|$)/;
// Each sensitive key has one of these texts, so a key with none of them needs no more work.
const HINT =
  /pass|pwd|contrase|secret|token|auth|cred|cookie|sess|csrf|xsrf|jwt|bearer|sig|dsn|cv[vc]|ssn|key|code|clave|card|otp|pin|sid|number/i;
// Short words. They match only a whole part of the key, so otp_code matches and footprint does not.
const PART = /^(?:sig|otp|pin|sid|cvcs?|ccnumber)$/;
// They match only the last part of the key, so db_pass matches and pass_rate does not.
const LAST_PART = /^(?:db)?pass$/;
/** The length of the longest word of PART and LAST_PART. */
const LONGEST_WORD = 8;
// Very common words. They match only the whole key or its last part after ".", "[" or "]".
const COMMON = /^(?:code|key|clave)$/;
// The words of a password or a token. The other words are also usual words before a colon.
const STRONG =
  /password|passwd|pwd|passphrase|secret|token|api_?key|access_?key|private_?key|encryption_?key|credential/;
const STRONG_END = /* @__PURE__ */ new RegExp(`(?:${STRONG.source})s?$`);
// The words of a password. A password can have each character, and a token cannot.
const PASSWORD = /password|passwd|pwd|passphrase|passcode|contrase|secret|credential/;

/**
 * The longest parent that the rules read. No usual parent is longer. Each child of an object reads
 * its parent again, so a longer parent counts as an empty text.
 */
export const MAX_PARENT = 64;
/** The longest key that can have a usual name. The value of a longer secret name is a secret. */
const MAX_KEY = 256;

const MORE_WORDS =
  /(?:backup|recovery|verification|mfa|2_?fa|two_?factor|one_?time|login|sms)_?code/;
const MORE_PART = /^(?:nip|clabe|totp)$/;
const MORE_HINT = /code|nip|clabe|totp/i;

/** What a usual name tells about its value. The names of the forms come after "check". */
type Usual =
  /** A number of tokens. All other values are secrets. */
  | "count"
  /** A number or an object of numbers. */
  | "usage"
  /** A usual word. */
  | "word"
  /** A mark such as <s>, or a usual word. */
  | "mark"
  /** The id of a record. It can be random. */
  | "id"
  /** The answer to a check of a card. */
  | "check"
  /** A text that is not random. */
  | "text"
  | Form;

/**
 * The form of a value that tells about a password. A person selects a password, so it does not look
 * random. The value stays only when it has the form that the end of the name tells.
 */
type Form = keyof typeof FORMS;

// The ends of a name that tells about a secret and holds none, for example token_type, with the form
// of their value. A long random value under such a name is still a secret.
const USUAL_ENDS: [end: RegExp, form: Form][] = [
  [/_(?:enabled|secure)$/, "flag"],
  [/_(?:ttl|expiration)$/, "time"],
  [/_algorithm$/, "algorithm"],
  [/_store$/, "store"],
  [/_(?:length|count|attempts|age|timeout|expires_in|balance)$/, "number"],
  [/_(?:at|expires)$/, "date"],
  [/_(?:hashers|validators|backends?|model|engine|generator)$/, "class"],
  [/_path$/, "path"],
  [/_domain$/, "host"],
  [/_version$/, "version"],
  [/_color$/, "color"],
  [/_label$/, "label"],
  [/_error$/, "sentence"],
  // password_app is a password.
  [/(?:^|_)(?:auth|oauth2?|session|authentication|authorization)_app$/, "name"],
  [
    /_(?:type|provider|status|method|driver|guards?|policy|origins|position|header_name|cookie_name|defaults|mode|source|strength)$/,
    "name",
  ],
];
// These ends have a value of one form after each name, for example token_ttl: 3600.
const FORM_ENDS = /_(?:secure|length|ttl|expiration|algorithm|store)$/;
// More names that hold no secret. The value of a name with the end "id" can be random.
const USUAL_NAMES =
  /^(?:auth_id|auth_user_id|tokenable_id|token_id|pin_id|token_name|secret_name|account_sid|message_sid|token_url|auth_url|authorization_url|call_sid|tokenizer|stop_token)$/;
// The names of a mark in the text of a language model.
const MARK_NAMES = /^(?:eos|bos|pad)_token$/;
const USAGE = /._(?:usage|tokens_details)$/;

// The words of a value that a person selects or types. It does not look random.
const SELECTED =
  /password|passwd|pwd|passphrase|passcode|contrase|secret|cvv|cvc|code(?:_|$)|(?:^|_)(?:pass|dbpass|pin|otp|totp|nip|clave|senha|mdp)\d*(?:_|$)/;

const HOLDER = /^(session|auth)(?:_?store)?$/i;
const HOLDER_FIELDS = /^(?:value|hash|data|payload|basic|digest)$/i;
// The names of an object with the parameters of a query or of a form.
const INPUT =
  /^(?:query|query_string|querystring|query_params|search_params|url_params|form|form_data|post_data|request_body|_get|_post|_request|.*_query)$/s;
// The names of an object with the data of a request. There, the value of "code" tells if it is a code
// of one use.
const REQUEST = /^(?:post|get|input|params|payload|body)$/;

// The last words of a name that holds a secret in a session.
const SESSION_WORDS =
  /^(?:senha|mdp|llave|firma|private|signing|seed|mnemonic|salt|reset|magic|codes|backup|ticket|nonce|remember|rememberme|pat|verifier|assertion|hmac|recovery|answer)$/;
// The last word of the name of an object with the messages or the rules of a validation.
const VALIDATIONS = /^(?:errors|rules|messages|validation|failed)$/;
// In these, a sentence can have two words.
const MESSAGES = /^(?:errors|messages|validation)$/;
// The last word of the name of an object with an answer. In it, each "code" is a cause.
const ANSWERS = /^(?:responses?|errors?|exceptions?)$/;
const REQUESTS = /^(?:request|req|config)$/;
const TOKEN_PARENTS = /^(?:tokens?|jwts?|oauth|credentials)$/;

// The names of the validation rules of Laravel, for example required|min:8.
const VALIDATION_RULE =
  /^(?:required|required_if|required_unless|required_with|required_without|nullable|sometimes|present|filled|prohibited|bail|string|integer|numeric|boolean|array|date|json|file|digits|digits_between|min|max|size|between|confirmed|same|different|regex|in|not_in|exists|unique|email|url|uuid|ulid|alpha|alpha_num|alpha_dash|lowercase|uppercase|starts_with|ends_with|current_password)$/;

/**
 * What the key rules tell about a key:
 * - no: the value stays. The rules for a text still apply to it.
 * - common: only a word of COMMON matches. In a text, "code: 5" is prose.
 * - unclear: the value tells if it is a secret. See Facts.
 * - fields: the value becomes [Filtered], but the rules look at each field of an object.
 * - yes: the value becomes [Filtered].
 */
export type Secret = "no" | "common" | "unclear" | "fields" | "yes";

const normalKey = (key: string): string => key.toLowerCase().replace(/[- ]/g, "_");

/** The form of a name for the option scrubAllow: authProvider and auth-provider are one name. */
export const exactKey = (key: string): string => key.toLowerCase().replace(/[-_ ]/g, "");

// The normal form with "_" between the words of a camel case key, so dbPass is db_pass. With
// `acronyms`, DBPass is also db_pass, but CVCs is cv_cs, so a rule must read the two forms.
const splitKey = (key: string, acronyms: boolean): string =>
  normalKey(
    /[A-Z]/.test(key)
      ? key.replace(
          acronyms ? /(?<=[a-z\d])[A-Z]|(?<=[A-Z])[A-Z](?=[a-z])/g : /(?<=[a-z\d])[A-Z]/g,
          "_$&",
        )
      : key,
  );

const isMark = (char: string): boolean => !/[\p{L}\p{N}]/u.test(char);

// The part of a key with no symbol around it: $pin in PHP is pin.
function onlyWord(part: string): string {
  let start = 0;
  let end = part.length;
  while (start < end && isMark(part.charAt(start))) start++;
  while (end > start && isMark(part.charAt(end - 1))) end--;
  return part.slice(start, end);
}

// The text with no character of this kind at its end. A pattern with "$" for this is quadratic.
function trimEnd(text: string, isEnd: (code: number) => boolean): string {
  let end = text.length;
  while (end && isEnd(text.charCodeAt(end - 1))) end--;
  return text.slice(0, end);
}
const isDigit = /* @__PURE__ */ oneOf("0123456789");
const isLower = /* @__PURE__ */ oneOf("abcdefghijklmnopqrstuvwxyz");
const isNoLower = (code: number): boolean => !isLower(code);
const isNoLetter = (code: number): boolean => !isLower(code | 32) || code > 127;
const noDigits = (text: string): string => trimEnd(text, isDigit);
const trimMarks = (text: string): string => {
  let end = text.length;
  while (end && isMark(text.charAt(end - 1))) end--;
  return text.slice(0, end);
};

const SEPARATOR = /[_.[\]]/;

// The rules for a key in all the places. `parent` is the key of the object that has this key.
function defaultRule(key: string, parent: string): Secret {
  if (!HINT.test(key)) return "no";
  let rule = wordsRule(normalKey(key), splitKey(key, true));
  if (rule === "no" && /[A-Z]/.test(key)) {
    // CVCs is one word, and sID and pIN are also one word.
    rule = wordsRule("", splitKey(key, false));
    if (rule === "no") rule = wordsRule("", splitKey(joinShort(key), true));
  }
  return rule === "common" && usualIn(parent, normalKey(key)) ? "no" : rule;
}

function wordsRule(normalText: string, splitText: string): Secret {
  const normal = withoutUsualWords(normalText, false);
  const split = withoutUsualWords(splitText, true);
  if (WORDS.test(normal) || WORDS.test(split)) return "yes";
  let before = "";
  let last = "";
  for (const raw of split.split(SEPARATOR)) {
    const word = noDigits(onlyWord(raw));
    if (
      PART.test(word) ||
      (last === "pass" && /^(?:code|word|phrase)s?$/.test(word)) ||
      (last === "cc" && /^numbers?$/.test(word))
    )
      return "yes";
    if (word) [before, last] = [last, word];
  }
  if (LAST_PART.test(last) && !(last === "pass" && before === "boarding")) return "yes";
  const names = split
    .split(/[.[\]]/)
    .map(onlyWord)
    .filter(Boolean);
  const name = names.pop() ?? "";
  return COMMON.test(name) && !usualIn(names.pop() ?? "", name) ? "common" : "no";
}

// True when a word of COMMON is usual in this parent, for example "code" in "country" and in
// "paymentError".
function usualIn(parent: string, name: string): boolean {
  if (!parent || parent.length > MAX_PARENT) return false;
  const last = splitKey(parent, true)
    .split(/[^a-z]/)
    .pop()!;
  return name === "code"
    ? /^(?:country|countries|currency|currencies|postal|zip|errors?|status|exception)$/.test(last)
    : name === "key" && /^(?:sort|cache)$/.test(last);
}

// A word of one small letter and then capitals is one word: sID is sid.
const joinShort = (key: string): string =>
  key.replace(/[a-z]+[A-Z]*[a-zA-Z]*/g, (word) =>
    /^[a-z][A-Z]+[^A-Z]*$/.test(word) ? word.toLowerCase() : word,
  );

// Puts "_" in the place of the usual words that contain a word of the rules: author but not
// authorize, secretary, possession, and a number of tokens or of session minutes. The other parts of
// the key still obey the rules, for example author_token and authorspin.
//
// `split` is true for the form with a border at each capital. Only that form shows where a word ends:
// secretaryName stays, and secretaryname does not.
function withoutUsualWords(key: string, split: boolean): string {
  let out = "";
  let copied = 0;
  const starts = /author|tokens?_?|sessions?_?|authentic|possession|assessid|secretar/g;
  for (let found = starts.exec(key); found; found = starts.exec(key)) {
    const at = found.index;
    const length = usualLength(key, at, split);
    if (!length) {
      starts.lastIndex = at + 1;
      continue;
    }
    out += `${key.slice(copied, at)}_`;
    copied = at + length;
    starts.lastIndex = copied;
  }
  return copied ? out + key.slice(copied) : key;
}

const AUTHOR = /author(?!_?i[sz])/y;
const AUTHOR_END = /ship|ity|ing|ed|s/y;
const COUNT = /(?:token|session)s?_?(?:count|limit|lifetime|minutes|seconds)(?=\]|$)/y;
const SECRETARY = /secretar(?:y|ies|iats?|ias?|ios?)/y;

const matchAt = (pattern: RegExp, text: string, at: number): number => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0].length ?? 0;
};

function usualLength(key: string, at: number, split: boolean): number {
  const author = matchAt(AUTHOR, key, at);
  if (author) {
    const end = matchAt(AUTHOR_END, key, at + author);
    return author + (end && endsWord(key, at + author + end) ? end : 0);
  }
  const count = matchAt(COUNT, key, at);
  if (count) return count;
  // "authenticated" is about a login.
  if (key.startsWith("authentic", at)) return key[at + 9] === "a" ? 0 : 9;
  if (key.startsWith("possession", at)) return 10;
  if (key.startsWith("assessid", at)) return split && isLower(key.charCodeAt(at - 1)) ? 0 : 6;
  const secretary = matchAt(SECRETARY, key, at);
  return secretary && !(split && isLower(key.charCodeAt(at + secretary))) ? secretary : 0;
}

// True when a word ends here: no letter comes next, or a short word of the rules comes next, as in
// authorspin. It reads only the longest of these words, because a key can have "author" many times.
function endsWord(key: string, at: number): boolean {
  const [word] = /^[a-z]*/.exec(key.slice(at, at + LONGEST_WORD + 1))!;
  return (
    !word ||
    PART.test(word) ||
    LAST_PART.test(word) ||
    (word === "cc" && key.startsWith("cc_number", at))
  );
}

// `session` or `auth` when the full name is one of them, or a store of one of them.
const holder = (name: string): string | undefined =>
  name.length > MAX_PARENT ? undefined : HOLDER.exec(onlyWord(name))?.[1]?.toLowerCase();
/** True for an object whose fields the rules read, although its name is a secret name. */
export const isHolder = (name: string): boolean => holder(name) !== undefined;

function hasMoreWord(key: string): boolean {
  const split = splitKey(key, true);
  return (
    MORE_WORDS.test(split) ||
    split.split(SEPARATOR).some((part) => MORE_PART.test(noDigits(onlyWord(part))))
  );
}

/**
 * The rule for a key. `parent` is the key of the object that has this key, or an empty text. With
 * `input`, the key is in a query, a form, a body or a header. There, "code" can be a code of one use,
 * and "key" can be an access key. In the data that the app writes, "code" is often the cause of the
 * error.
 */
export function ruleOf(key: string, parentName: string, input: boolean): Secret {
  const parent = parentName.length > MAX_PARENT ? "" : parentName;
  if (key.length > MAX_PARENT) return findRule(key, parent, input);
  const id = `${input ? 1 : 0}${parent}\n${key}`;
  let rule = known.get(id);
  if (!rule) {
    rule = findRule(key, parent, input);
    if (known.size >= MAX_KNOWN) known.clear();
    known.set(id, rule);
  }
  return rule;
}

/** The rules of the last names. The rows of a log or of a table have the same names. */
const known = /* @__PURE__ */ new Map<string, Secret>();
const MAX_KNOWN = 1000;

function findRule(key: string, parent: string, input: boolean): Secret {
  const kind = holder(parent);
  if (kind) {
    // auth: {"0": "ana", "1": "hunter2"} is a list in PHP.
    if (/^\d+$/.test(key)) return "yes";
    const name = onlyWord(key);
    if (HOLDER_FIELDS.test(name) || (kind === "session" && /^id$/i.test(name))) return "fields";
  }
  let rule = defaultRule(key, parent);
  if (rule !== "yes" && MORE_HINT.test(key) && hasMoreWord(key)) rule = "yes";
  if (rule === "yes") {
    if (key.length > MAX_KEY) return "yes";
    if (isUnder(key, parent, VALIDATIONS) || usual(key)) return "unclear";
    return isHolder(key) ? "fields" : "yes";
  }
  if (rule === "common" && isCodeOrKey(key)) {
    const full = withParent(key, parent);
    if (full && isSecret(full)) return "yes";
    if (input) return "common";
    if (isCode(key) && isRequest(parent)) return "unclear";
    return isInput(parent) ? "common" : "no";
  }
  if (rule === "no" && isTokenField(key, parent)) return "unclear";
  return rule;
}

const isSecret = (name: string): boolean => defaultRule(name, "") === "yes" || hasMoreWord(name);

// True for "access" and "refresh" in an object with tokens.
const isTokenField = (key: string, parent: string): boolean =>
  key.length <= MAX_PARENT &&
  /^(?:access|refresh)$/i.test(onlyWord(key)) &&
  (isHolder(parent) || endsWithWord(parent, TOKEN_PARENTS));

// The last word of a name, in small letters: "response" in apiResponse.
function lastWord(name: string): string {
  if (name.length > MAX_PARENT) return "";
  return trimEnd(splitKey(name, true), isNoLower)
    .split(/[^a-z]/)
    .pop()!;
}
const endsWithWord = (name: string, words: RegExp): boolean => words.test(lastWord(name));

/** Tells if the object with this name is in an answer. Undefined: the name does not change it. */
export function answers(name: string): boolean | undefined {
  const last = lastWord(name);
  return ANSWERS.test(last) ? true : REQUESTS.test(last) ? false : undefined;
}

/** True for a name that ends with a word of SESSION_WORDS. In a session, it holds a secret. */
export function isSessionSecret(key: string): boolean {
  // Laravel writes remember_web_ and a SHA-1.
  const end = key.slice(-MAX_PARENT).replace(/_[\da-f]{40}$/i, "");
  const name = trimEnd(end, isNoLetter);
  const last = lastWord(name);
  // remember_me and rememberMe
  if (/^(?:me|web)$/.test(last)) return lastWord(name.slice(0, -last.length)) === "remember";
  return SESSION_WORDS.test(last);
}

/** True when the key ends with a word such as "password". */
export const isStrong = (key: string): boolean => STRONG_END.test(normalKey(key));
/** True when the key contains a word such as "password". */
export const hasStrong = (key: string): boolean => STRONG.test(normalKey(key));
/** True for the name of a password. */
export const isPassword = (key: string): boolean =>
  PASSWORD.test(normalKey(key)) || endsWithWord(key, LAST_PART);

function usual(key: string): Usual | undefined {
  const split = trimMarks(splitKey(key, true));
  const kind = usualName(split);
  if (kind || !split.includes(".") || /[[\]]/.test(split)) return kind;
  // session.timeout is session_timeout. The dot is not a part of the names of an id.
  const dotted = usualName(split.replace(/\./g, "_"));
  return dotted === "id" ? undefined : dotted;
}

function usualName(split: string): Usual | undefined {
  const at = Math.max(split.lastIndexOf("."), split.lastIndexOf("["), split.lastIndexOf("]")) + 1;
  const name = split.slice(at);
  const kind = kindOf(name);
  // password[login_type] is a part of a password.
  return kind && !(at && isSecret(split.slice(0, at))) ? kind : undefined;
}

function kindOf(name: string): Usual | undefined {
  // password_check is a password.
  if (name === "cvc_check") return "check";
  if (USAGE.test(name)) return "usage";
  const isSelected = SELECTED.test(name);
  // A number of tokens, for example max_tokens. The full name "tokens" is a list of tokens.
  if (
    name !== "tokens" &&
    /(?:^|_)tokens(?:_|$)/.test(name) &&
    (/._tokens$/.test(name) || !isSelected)
  )
    return !isSelected && /(?:^|_)reset(?:_|$)/.test(name) ? "time" : "count";
  if (MARK_NAMES.test(name)) return "mark";
  if (/^authenticators?$/.test(name)) return "word";
  if (USUAL_NAMES.test(name)) return name.endsWith("id") ? "id" : "text";
  const form = USUAL_ENDS.find(([end]) => name.search(end) > (end.source.startsWith("(") ? -1 : 0));
  if (!form) return undefined;
  return isSelected || FORM_ENDS.test(name) ? form[1] : "text";
}

// The last part of a key: "code" in user[code].
const lastName = (key: string): string =>
  key
    .split(/[.[\]]/)
    .map(onlyWord)
    .filter(Boolean)
    .pop() ?? "";
/** True for the names "code" and "key", also as the last part of a key. */
export const isCodeOrKey = (key: string): boolean =>
  /code|key/i.test(key) && /^(?:code|key)$/i.test(lastName(key));
/** True for the name "code". */
export const isCode = (key: string): boolean => /code/i.test(key) && /^code$/i.test(lastName(key));

// The name of the parent and the last part of the key: api_key for "key" in "api", and for api.key.
function withParent(key: string, parent: string): string {
  const names = key
    .split(/[.[\]]/)
    .map(onlyWord)
    .filter(Boolean);
  const name = names.pop();
  const before = names.pop() ?? lastName(parent);
  return name && before && before.length <= MAX_PARENT ? `${before}_${name}` : "";
}

// The last part of the name of an object: "body" in request.body.
const parentName = (parent: string): string =>
  !parent || parent.length > MAX_PARENT
    ? ""
    : trimMarks(splitKey(parent, true))
        .split(/[.[\]$]/)
        .pop()!;
/** True for the name of an object with the parameters of a query or a form. */
export const isInput = (parent: string): boolean => INPUT.test(parentName(parent));
/** True for the name of an object with the data of a request. */
export const isRequest = (parent: string): boolean =>
  isInput(parent) || REQUEST.test(parentName(parent));

/** True for the name of the number of a phone. It can pass the check of a card. */
export const isPhoneId = (name: string): boolean =>
  /imei/i.test(name) &&
  name.length <= MAX_PARENT &&
  splitKey(name, true)
    .split(/[^a-z]/)
    .includes("imei");

// True for a key in an object with one of the names: "password" and password.required in "errors", and
// errors.password.
function isUnder(key: string, parent: string, names: RegExp): boolean {
  if (endsWithWord(parent, names)) return true;
  if (!/[.[\]]/.test(key)) return false;
  const [before] = key
    .split(/[.[\]]/)
    .filter(Boolean)
    .slice(-2, -1);
  return before !== undefined && endsWithWord(before, names);
}

/**
 * What a key with the rule "unclear" tells about its value. The rules read the key one time, and then
 * each item of a long list needs only these facts.
 */
export class Facts {
  private readonly isLong: boolean;
  private readonly usual: Usual | undefined;
  private readonly inValidation: boolean;
  private readonly inMessages: boolean;
  private readonly isCode: boolean;
  private readonly inInput: boolean;
  private readonly isHolder: boolean;

  /** `hasState` tells that the object also has "state", as the answer of an OAuth server has. */
  constructor(
    name: string,
    parentName = "",
    private readonly hasState = false,
  ) {
    this.isLong = name.length > MAX_KEY;
    const [key, parent] = this.isLong ? ["", ""] : [name, parentName];
    this.usual = usual(key);
    this.inValidation = isUnder(key, parent, VALIDATIONS);
    this.inMessages = isUnder(key, parent, MESSAGES);
    this.isCode = isCode(key);
    this.inInput = isInput(parent);
    this.isHolder = isHolder(key);
  }

  /** Tells if a text or a number is a secret. */
  isSecretText(value: string): boolean {
    if (this.isLong) return true;
    if (this.inValidation && (isMessage(value) || (this.inMessages && isShortMessage(value))))
      return false;
    const { usual } = this;
    switch (usual) {
      case "id":
        return false;
      case "count":
      case "usage":
        return !isCount(value);
      case "word":
        return !isUsualWord(value);
      case "mark":
        return !(isTextMark(value) || isUsualWord(value));
      case "check":
        return !/^(?:pass|fail|unavailable|unchecked)$/.test(value);
      case "text":
        return isLongToken(value);
      case undefined:
        break;
      default:
        return !hasForm(usual, value);
    }
    if (this.inValidation) return true;
    if (!this.isCode) return isToken(value);
    if (this.hasState) return true;
    // The names of INPUT are not the names of an answer.
    if (this.inInput) return !isCause(value);
    return /^\d{4,8}$/.test(value) || isToken(value);
  }

  /** Tells if an object is a secret. Undefined: the rules must read the object. */
  isSecretObject(): boolean | undefined {
    if (this.isLong) return true;
    // The rules read the fields of session_store: {"driver": "redis"}.
    if (this.isHolder) return false;
    switch (this.usual) {
      case "count":
      case "word":
      case "mark":
      case "check":
        return true;
      case "id":
      case "text":
        return false;
      case undefined:
        return this.isCode ? this.inInput : this.inValidation;
      default:
        return undefined;
    }
  }

  /** Tells if a value is a secret. In a list, each item counts. */
  holdsSecret(value: unknown): boolean {
    if (value === null || value === undefined || typeof value === "boolean") return false;
    if (Array.isArray(value)) return value.some((item) => this.holdsSecret(item));
    if (typeof value !== "object") return this.isSecretText(String(value));
    const { usual } = this;
    return (
      this.isSecretObject() ??
      !(usual === "usage" ? hasOnlyNumbers(value) : hasFields(usual as Form, value))
    );
  }
}

// True for a number and for an object of numbers, at all depths.
const hasOnlyNumbers = (value: unknown): boolean =>
  value === null ||
  typeof value === "number" ||
  (typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value).every(hasOnlyNumbers));

const isCommonWord = (value: string): boolean => /^[a-z]{0,14}$/.test(value);
const ALGORITHM =
  /^(?:argon2(?:i|d|id)?|pbkdf2(?:_sha256)?|md5|sha1|sha-?(?:256|512)|sha384|hs(?:256|384|512)|rs(?:256|512)|es256|ed25519)$/i;
const STORE =
  /^(?:array|cache|cookies?|database|db|dynamodb|files?|memcached|memory|mongodb|mysql|postgres|redis|sqlite)$/;

const FORMS = {
  /** password_enabled: 1 */
  flag: (value: string) => /^(?:0|1|yes|no|on|off|auto)$/.test(value),
  /** password_attempts: 3 */
  number: (value: string) => isCount(value),
  /** password_updated_at: 2026-12-24 */
  date: (value: string) => isDate(value),
  /** token_ttl: 1h and tokens_reset: 2026-12-24T10:40:00Z */
  time: (value: string) => isCount(value) || isDuration(value) || isDate(value),
  /** password_algorithm: argon2id */
  algorithm: (value: string) => isCommonWord(value) || ALGORITHM.test(value),
  /** password_type: bcrypt */
  name: isCommonWord,
  /** session_store: redis */
  store: (value: string) => STORE.test(value) || isClass(value),
  /** password_hashers: ["app.auth.Hasher"] */
  class: (value: string) => isCommonWord(value) || isClass(value),
  /** password_path: /run/secrets/db */
  path: (value: string) => /^[/~.]/.test(value) && /\/.*\//s.test(value) && isReadable(value),
  /** password_domain: auth.example.com */
  host: (value: string) => isHost(value.replace(/^\.+/, "")),
  /** password_version: 3 */
  version: (value: string) => /^v?\d{1,3}(?:\.\d{1,3})*$/.test(value),
  /** pin_color: #ff0000 */
  color: (value: string) => isCommonWord(value) || /^#(?:[\da-f]{3}){1,2}$/i.test(value),
  /** password_label: Your password */
  label: (value: string) => isCommonWord(value) || /^\p{Lu}\p{L}*(?: \p{L}+)+$/u.test(value),
  /** password_error: The password is too short. */
  sentence: (value: string) => isMessage(value) || isShortMessage(value),
};

const hasForm = (form: Form, value: string): boolean =>
  /^(?:true|false|null)?$/.test(value) || FORMS[form](value);

// True for an object with only small numbers, usual words and values of this form, for example
// password_policy: {"min": 8}.
function hasFields(form: Form, value: unknown): boolean {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return !Number.isInteger(value) || Math.abs(value) < 1000;
  if (typeof value === "string") return hasForm(form, value) || hasForm("class", value);
  return Object.values(value as object).every((item) => hasFields(form, item));
}

// True for 6m0s, 1.5s, 20ms and 7 days.
const isDuration = (value: string): boolean =>
  /^(?:[\d.]{1,6} ?(?:ms|s|m|h|d|w|seconds?|minutes?|hours?|days?)(?![a-z])){1,4}$/.test(value);

// True for a mark in the text of a language model: <|endoftext|>, </s> and [PAD].
const isTextMark = (value: string): boolean =>
  /^(?:<[a-z_|/ ]{1,32}>|\[[a-z_|/ ]{1,32}\])$/i.test(value) && !isLongToken(value.slice(1, -1));

const isReadable = (value: string): boolean => !/\s/.test(value) && !isLongToken(value);

// True for the name of a class with its module: accounts.User and App\Models\User.
const isClass = (value: string): boolean =>
  /^[a-z]\w*(?:[.\\][a-z]\w*)+$/i.test(value) && isReadable(value);

// True for 2026-12-24, also with a time, and for the seconds, the milliseconds or the microseconds
// since 1970.
const isDate = (value: string): boolean =>
  /^1(?:\d{9}|\d{12}|\d{15})(?:\.\d+)?$/.test(value) ||
  /^\d{4}-\d\d-\d\d(?:[T ][\dT :.+\-ZUC]{0,29})?$/.test(value);

/** True for the message or the rule of a validation: 3 or more words, or required|min:8. */
export function isMessage(value: string): boolean {
  if (/\S\s+\S+\s+\S/.test(value)) return !isLongToken(value);
  let isKnown = false;
  for (const rule of value.split("|")) {
    const [, name, options = ""] = /^([a-z_]+)(?::(.*))?$/s.exec(rule) ?? [];
    if (!name) return false;
    // min:8 and same:new_password, and not in:Verano2026!.
    const isRule =
      name === "regex"
        ? options.startsWith("/")
        : !options.split(",").some((option) => /\d/.test(option) && /[a-z]/i.test(option));
    if (!isRule) return false;
    isKnown ||= VALIDATION_RULE.test(name);
  }
  return isKnown;
}

/**
 * True for a message of two words: "Too short" and "Session expired.". A text with a digit or a symbol
 * can be a password.
 */
export const isShortMessage = (value: string): boolean =>
  /^\p{Lu}\p{L}* \p{L}+\.?$/u.test(value) && !isLongToken(value);

// True for one or more usual words: LOGIN, form_login and LOGIN PLAIN. A random text has a digit or a
// long word. "Authenticator" has 13 letters.
const isUsualWord = (value: string): boolean =>
  isWords(value) &&
  !/\d/.test(value) &&
  splitKey(value, true)
    .split(/[_.]/)
    .every((word) => word.length <= 13);

// True for a number of tokens, also as a text, for example in a tag.
const isCount = (value: string): boolean => /^-?[\d.]{1,12}$/.test(value);

// The changes between a letter and a digit in a text.
const changes = (text: string): number => text.match(/\d(?=\D)|\D(?=\d)/g)?.length ?? 0;

// True for a text that has a long part with letters and digits in no order. The name of a class, for
// example PBKDF2SHA1PasswordHasher, and a UUID do not have one.
const isLongToken = (value: string): boolean =>
  (value.match(/[a-z\d]{16,}/gi) ?? []).some(
    (part) =>
      changes(part) >= (part.length < 32 ? 5 : 3) ||
      // In random text, small letters, capitals and digits change at each second character.
      (part.match(/\d(?=\D)|[a-z](?=[A-Z\d])|[A-Z](?=[a-z\d])/g)?.length ?? 0) * 5 >=
        part.length * 2,
  );

/** Tells if a parameter of a route is a secret. `before` is the part of the path before it. */
export function isSecretPart(name: string, before: string, value: string, rule: Secret): boolean {
  const exact = exactKey(name);
  const isId = /^\d+$/.test(value);
  if (rule === "no") return false;
  if (rule === "unclear") return new Facts(name, before).isSecretText(value);
  // /pins/44 is a pin on a map, and /unlock/4821 is a secret.
  if (rule === "yes") return !(isId && exact === "pin" && before.toLowerCase() === "pins");
  // The id of a record: /courses/12/sessions/88.
  if (isId && (exact === "session" || exact === "key")) return false;
  return exact !== "key" || !isWords(value);
}

// True for a name that a person wrote: site_name, siteName and blue-mug-2.
function isWords(value: string): boolean {
  if (value.length > MAX_PARENT || !/[a-z]/i.test(value)) return false;
  // Random letters have capitals in no order, so their words are short.
  const isMixed = /[a-z]/.test(value) && /[A-Z]/.test(value);
  const word = isMixed ? /^(?:\d{1,4}|[a-z]{3,20})$/ : /^(?:\d{1,4}|[a-z]{1,20})$/;
  return splitKey(value, true)
    .split(/[_.]/)
    .every((part) => word.test(part));
}

// True for the form of a token: no white space, and letters and digits in no order. A word with a
// number, for example E1001, HTTP_404 or v1beta1, is not a token.
const isToken = (value: string): boolean =>
  value.length >= 8 &&
  /^[\w.~+/=|-]+$/.test(value) &&
  value.split(/[^a-z\d]/i).some((part) => part.length >= 6 && changes(part) >= 3);

// True for the cause of an error: two or more words, for example card_declined and E_TIMEOUT.
const isCause = (value: string): boolean =>
  value.length <= MAX_PARENT &&
  /^(?:[A-Za-z][a-z]*|[A-Z]+)(?:[_.-](?:[A-Za-z][a-z]*|[A-Z]+))+$/.test(value);
