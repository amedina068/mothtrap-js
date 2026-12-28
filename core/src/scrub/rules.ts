// The PII rules for the values of an event. See work.ts.

import { cards } from "./cards";
import { isPlainText } from "./fields";
import { jsonKeys } from "./json";
import {
  answers,
  exactKey,
  Facts,
  hasStrong,
  isCode,
  isHolder,
  isInput,
  isPassword,
  isPhoneId,
  isRequest,
  isSecretPart,
  isSessionSecret,
  isStrong,
  MAX_PARENT,
  ruleOf,
  type Secret,
} from "./keys";
import { routeParts } from "./route";
import { isTokenLike, pathStart, privateKeys, values } from "./text";
import { hideUserInfo } from "./user-info";
import { FILTERED, parse } from "./work";

type Fields = Record<string, unknown>;

/** The place of a value. It selects the rules. */
interface Place {
  /**
   * The query of a URL, a form, a body or a header. There, "code" can be a code of one use, and "key"
   * can be an access key. In the other data, "code" is often the cause of the error.
   */
  input?: boolean;
  /** The value is in an answer or in an error, for example in "response". There, "code" is the cause. */
  inAnswer?: boolean;
  /** The value is in an object such as "session", at each depth. */
  inSession?: boolean;
  /** The value is in the data of the user, so a phone number with "+" is not a card number. */
  ofUser?: boolean;
  /** The text is an id, so its digits are not a card number. */
  isId?: boolean;
}

/** The parameters that come with the "code" of an OAuth request. */
const OAUTH = ["grant_type", "redirect_uri", "code_verifier"];

/** A text that no rule changes: a short word with no digit, or a short number. */
const PLAIN = /^(?:[a-z_]{0,16}|\d{1,12})$/i;

/** The secret names that the server sends, because no gap comes before the word: userCVC and s3pass. */
const GLUED = /(?:cv[cv]|\d(?:pass|pin|otp))s?\d*$/i;

/** The rules for one place of an event. */
export class Rules {
  readonly input: boolean;
  readonly inAnswer: boolean;
  readonly inSession: boolean;
  readonly ofUser: boolean;
  readonly isId: boolean;

  /** `allowed` has the names of the option scrubAllow in the form of `exactKey`. */
  constructor(
    private readonly allowed: string[],
    private readonly place: Place = {},
  ) {
    this.input = !!place.input;
    this.inAnswer = !!place.inAnswer;
    this.inSession = !!place.inSession;
    this.ofUser = !!place.ofUser;
    this.isId = !!place.isId;
  }

  with(place: Place): Rules {
    return new Rules(this.allowed, { ...this.place, ...place });
  }

  /** The same rules for the parameters of a query or a form. */
  ofInput(): Rules {
    return this.input ? this : this.with({ input: true });
  }

  /** The rules for the value of the object with this name. */
  under(name: string): Rules {
    const inAnswer = answers(name) ?? this.inAnswer;
    const inSession = this.inSession || isHolder(name);
    return inAnswer === this.inAnswer && inSession === this.inSession
      ? this
      : this.with({ inAnswer, inSession });
  }

  /** The rule for a key. `parent` is the key of the object that has this key, or an empty text. */
  rule(key: string, parent: string): Secret {
    let rule = ruleOf(key, parent, this.input);
    if (this.inSession && isSessionSecret(key)) rule = "yes";
    if (rule === "no" && GLUED.test(key)) rule = "yes";
    if (rule === "no" || (rule === "unclear" && this.inAnswer && isCode(key))) return "no";
    return this.allowed.length && this.allowed.includes(exactKey(key)) ? "no" : rule;
  }

  /** The rule for a key in a text, where no rule looks at the fields of an object. */
  textRule(key: string): Secret {
    const rule = this.rule(key, "");
    return rule === "fields" ? "yes" : rule;
  }

  /** True for a key with its value in a text. */
  isSecretPair(key: string, value: string): boolean {
    const rule = this.rule(key, "");
    return rule === "unclear" ? new Facts(key).isSecretText(value) : rule !== "no";
  }

  isStrong(key: string): boolean {
    return isStrong(key);
  }

  hasStrong(key: string): boolean {
    return hasStrong(key) && /^(?:yes|unclear)$/.test(this.textRule(key));
  }

  /** The clean form of a text. `parent` is the key that has the text. */
  text(text: string, parent = "", levels = 3): string {
    if (PLAIN.test(text)) return text;
    const isQuery =
      !this.input &&
      text.includes("=") &&
      isRequest(parent) &&
      isPairs(text) &&
      (isInput(parent) || this.hasSecretCode(text, parent));
    const clean = hideUserInfo(values(text, parent, isQuery ? this.ofInput() : this));
    if (!levels || !clean.includes("%")) return clean;
    // Percent-encoded text, for example the URL in a parameter, gets the same rules. When it has a
    // secret, no part of it goes out.
    return clean.replace(/[^\s"'`<>&=;?#/]+/g, (part) => {
      if (part.includes(FILTERED)) return part;
      // An incorrect code must not stop the read of the others, as in decodeURIComponent.
      const read = part.replace(/%([\da-f]{2})/gi, (_, code: string) =>
        String.fromCharCode(Number.parseInt(code, 16)),
      );
      return read === part || this.text(read, parent, levels - 1) === read ? part : FILTERED;
    });
  }

  // True when a "code" in the pairs of a query is a code of one use.
  private hasSecretCode(text: string, parent: string): boolean {
    if (this.inAnswer) return false;
    return text.split("&").some((pair) => {
      const [key, value] = halves(pair, "=");
      return value !== undefined && isCode(key) && new Facts(key, parent).isSecretText(value);
    });
  }

  /**
   * The clean form of a value, at all depths. The value is a copy that `normalize` made, so it has a
   * limit of depth. `parent` is the key that has the value. An array gives its own key to its items.
   */
  deep(value: unknown, parent = ""): unknown {
    if (typeof value === "string") return this.text(value, parent);
    if (Array.isArray(value)) return value.map((item) => this.deep(item, parent));
    if (!value || typeof value !== "object") return value;
    const isOauth = !this.input && OAUTH.some((key) => key in value);
    const hasState = "state" in value;
    const out: Fields = {};
    for (const [key, item] of Object.entries(value))
      out[this.newKey(key, value, out)] = (isOauth && isCode(key) ? this.ofInput() : this).entry(
        key,
        item,
        parent,
        hasState,
      );
    return out;
  }

  /** The clean form of the data of a breadcrumb. It can have the URL and the query of a request. */
  crumb(data: object): Fields {
    const out = this.deep(data) as Fields;
    const query = out["http.query"];
    if (typeof out.url === "string") out.url = this.url(out.url);
    if (typeof query === "string")
      out["http.query"] = query.startsWith("?")
        ? `?${this.query(query.slice(1))}`
        : this.query(query);
    return out;
  }

  /** The clean value of a header. `isUrl` is true for a header with a URL, for example Referer. */
  header(name: string, value: string, isUrl: boolean): string {
    const clean = this.ofInput().entry(name, value) as string;
    return isUrl && clean !== FILTERED ? this.url(clean) : clean;
  }

  /** The clean value of a key. `hasState` is true when the object has the key "state". */
  entry(key: string, value: unknown, parent = "", hasState = false): unknown {
    let rule = this.rule(key, parent);
    if (rule === "unclear")
      rule = new Facts(key, parent, hasState).holdsSecret(value) ? "yes" : "no";
    if (rule !== "no" && !(rule === "fields" && isObject(value)))
      return isPlainValue(value) ? value : FILTERED;
    // A list in PHP can be an object with the keys 0, 1 and more. No rule needs a long name.
    const next = /^\d*$/.test(key) ? parent : key.length > MAX_PARENT ? "" : key;
    const hasFields =
      typeof value === "string" ? value.includes("{") : !!value && typeof value === "object";
    return (hasFields ? this.under(next) : this).deep(value, next);
  }

  /**
   * The clean form of a URL: its login, the parts of its path that are a token or that the route names
   * as a secret, its query and its fragment. `transaction` can be the template of the route.
   */
  url(url: string, transaction = ""): string {
    const query = url.indexOf("?") + 1;
    const [rest, fragment] = halves(query ? this.longPassword(url, query) : url, "#");
    const clean = this.pathAndQuery(rest, transaction);
    return fragment === undefined ? clean : `${clean}#${this.fragment(fragment)}`;
  }

  private pathAndQuery(url: string, transaction: string): string {
    const [path, query] = halves(url, "?");
    const clean = this.path(path, transaction);
    return query === undefined ? clean : `${clean}?${this.query(query)}`;
  }

  // The path of a URL with its scheme and its host.
  private path(url: string, transaction: string): string {
    const input = this.ofInput();
    const at = pathStart(url);
    const path = url.slice(at);
    const parts = routeParts(transaction, path, (name, before, value) =>
      isSecretPart(name, before, value, input.rule(name, before)),
    );
    const named = path
      .split("/")
      .map((part, index) => (parts[index] === "secret" && !isPlainText(part) ? FILTERED : part))
      .join("/");
    const clean = input.text(url.slice(0, at) + named);
    const start = pathStart(clean);
    return (
      clean.slice(0, start) +
      clean
        .slice(start)
        .split("/")
        .map((part, index) =>
          isTokenLike(part) && parts[index] !== "usual" ? FILTERED : part && input.text(part),
        )
        .join("/")
    );
  }

  // The fragment can have a route of the page (#/reset?token=x) or parameters (#access_token=x).
  private fragment(fragment: string): string {
    if (fragment.includes("?") || /^[/!]/.test(fragment)) return this.pathAndQuery(fragment, "");
    return fragment.includes("=") ? this.query(fragment) : this.ofInput().text(fragment);
  }

  /** The clean form of a query: pairs with "&" between them. */
  query(query: string): string {
    const input = this.ofInput();
    return this.longPassword(query, 0)
      .split("&")
      .map((pair) => {
        const [key, value] = halves(pair, "=");
        if (value === undefined || isPlainText(value)) return pair;
        if (input.isSecretPair(formText(key), value)) return `${key}=${FILTERED}`;
        const clean = input.text(value);
        if (clean !== value) return `${key}=${clean}`;
        // The decoded value can have a token, for example Bearer%20abc.def-123456.
        const decoded = formText(value);
        return decoded !== value && input.text(decoded) !== decoded ? `${key}=${FILTERED}` : pair;
      })
      .join("&");
  }

  // Filters a password that has "&" or "#" and then an "@": password=a&b#c@db.test. The pairs start at
  // the index. The password goes to the end of the part with the last "@".
  private longPassword(text: string, start: number): string {
    const last = text.lastIndexOf("@");
    if (last < 0) return text;
    const input = this.ofInput();
    let index = start;
    for (const pair of text.slice(start).split("&")) {
      const end = index + pair.length;
      const [key, value] = halves(pair, "=");
      if (
        value !== undefined &&
        isPassword(key) &&
        !isPlainText(value) &&
        input.isSecretPair(formText(key), value)
      ) {
        const from = end - value.length;
        if (!(last > end || value.includes("#")) || last < from) break;
        const next = text.slice(last).search(/[&#]/);
        return text.slice(0, from) + FILTERED + (next < 0 ? "" : text.slice(last + next));
      }
      index = end + 1;
    }
    return text;
  }

  /**
   * The clean form of a body that is a text. JSON text gets the rules of `deep` and stays a text. A
   * form (`isForm`) or a text of pairs gets the rules of `query`.
   */
  body(body: string, isForm = false): string {
    const input = this.ofInput();
    if (/^\s*(?:\{|\[(?!Filtered\]))/.test(body)) {
      const value = parse(body);
      // A body that is cut, or that is not correct JSON.
      if (value === undefined) return input.text(jsonKeys(body, "", true, 0, input));
      const json = JSON.stringify(this.jsonBody(value));
      // The body can have each line of a private key in its own text.
      return json.includes("PRIVATE KEY") ? privateKeys(json) : json;
    }
    return isForm || isPairs(body) ? this.query(body) : input.text(body);
  }

  /** The clean form of a body that is a value. */
  bodyValue(value: unknown): unknown {
    const clean = this.jsonBody(value);
    const json = JSON.stringify(clean) ?? "";
    // A private key can be in many texts, for example one text for each line.
    return json.includes("PRIVATE KEY") && privateKeys(json) !== json ? FILTERED : clean;
  }

  // The rules of `deep`, and a card number that is a number.
  private jsonBody(value: unknown): unknown {
    return this.numbers(this.ofInput().deep(value), "");
  }

  private numbers(value: unknown, parent: string): unknown {
    if (Array.isArray(value)) return value.map((item) => this.numbers(item, parent));
    if (typeof value === "number") {
      const text = String(value);
      return cards(text, isPhoneId(parent), false) === text ? value : FILTERED;
    }
    if (!isObject(value)) return value;
    const out: Fields = {};
    for (const [key, item] of Object.entries(value)) out[key] = this.numbers(item, key);
    return out;
  }

  /** The clean name of a key. If two keys get the same name, the second one is "[Filtered] 2". */
  private newKey(key: string, from: object, to: object): string {
    if (PLAIN.test(key)) return key;
    const clean = this.ofInput().text(key);
    if (clean === key) return key;
    let name = clean;
    for (let count = 2; name in from || name in to; count++) name = `${clean} ${count}`;
    return name;
  }
}

const isObject = (value: unknown): value is Fields =>
  !!value && typeof value === "object" && !Array.isArray(value);

// The text before the first mark, and the text after it.
function halves(text: string, mark: string): [before: string, after?: string] {
  const at = text.indexOf(mark);
  return at < 0 ? [text] : [text.slice(0, at), text.slice(at + 1)];
}

// The decoded form of a key or of a value of a query. An incorrect code stays.
const formText = (text: string): string =>
  /[%+]/.test(text) ? (new URLSearchParams(`=${text}`).get("") ?? text) : text;

// True when the text is pairs with "&" between them, and each key is a text with no white space.
const isPairs = (text: string): boolean =>
  text !== "" && text.split("&").every((pair) => /^[^=\s]+=/.test(pair));

// True for a value that is never a secret: null, true, false and an empty value.
const isPlainValue = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  typeof value === "boolean" ||
  (typeof value === "string" && isPlainText(value)) ||
  (typeof value === "object" && !Object.keys(value).length);
