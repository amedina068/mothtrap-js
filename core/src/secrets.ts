import { isSensitiveParam } from "./serialize";

// The value rules. Only the Node build has them. The browser build has a size
// limit, so there only the server applies these rules.

// Tokens with a known start, a private key, a Bearer or Basic value and the password of a URL.
const SECRETS =
  /-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*|:\/\/[^\s/:@]*:[^\s/@]+@|\b[Bb]earer\s+(?=[\w.~+/=|-]*[\d.~+/=|_-])[\w.~+/=|-]{8,}|\b[Bb]asic\s+(?=[\w+/-]*(\d|[+/=]|[a-z][A-Z]))[\w+/-]{8,}=*|\b(((mt|rb)[sp]|[sr]k_(live|test)|whsec|gh[pousr]|github_pat)_|xox[a-z]-|sk-|AIza|eyJ)[\w.+/=-]{16,}|\bA[KS]IA[A-Z0-9]{16}/g;

// A parameter of a query or of a path, for example "?access_token=abc" or ";jsessionid=1".
const PARAMETERS = /([?&;]([\w.~%[\]-]{1,64})=)[^\s&;#"'<>]+/g;

// The digits of a card number, or a UUID. About 1 of 500 UUIDs has digits that pass the check.
const CARDS = /(\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b)|\b[2-9](?:[ -]?\d){12,18}\b/gi;

/** The text with [Filtered] in the place of each secret and each card number. */
export function hideSecrets(text: string): string {
  const plain = text
    .replace(SECRETS, "[Filtered]")
    .replace(PARAMETERS, (all, start: string, key: string) =>
      isSensitiveParam(key) ? `${start}[Filtered]` : all,
    );
  return plain.replace(CARDS, (run, uuid?: string) => {
    if (uuid) return run;
    // The Luhn check.
    let sum = 0;
    [...run.replace(/\D/g, "")].reverse().forEach((digit, index) => {
      const value = Number(digit) * ((index % 2) + 1);
      sum += value > 9 ? value - 9 : value;
    });
    return sum % 10 ? run : "[Filtered]";
  });
}
