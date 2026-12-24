// The value rules. Only the Node build has them. The browser build has a size
// limit, so there only the server applies these rules.

// Tokens with a known start, a private key, a Bearer value and the password of a URL.
const SECRETS =
  /-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*|:\/\/[^\s/:@]*:[^\s/@]+@|\b[Bb]earer\s+(?=[\w.~+/=|-]*[\d.~+/=|_-])[\w.~+/=|-]{8,}|\b(((mt|rb)[sp]|[sr]k_(live|test)|whsec|gh[pousr]|github_pat)_|xox[a-z]-|sk-|AIza|eyJ)[\w.+/=-]{16,}|\bA[KS]IA[A-Z0-9]{16}/g;

/** The text with [Filtered] in the place of each secret and each card number. */
export function hideSecrets(text: string): string {
  return text.replace(SECRETS, "[Filtered]").replace(/\b[2-9]([ -]?\d){12,18}\b/g, (run) => {
    // The Luhn check.
    let sum = 0;
    [...run.replace(/\D/g, "")].reverse().forEach((digit, index) => {
      const value = Number(digit) * ((index % 2) + 1);
      sum += value > 9 ? value - 9 : value;
    });
    return sum % 10 ? run : "[Filtered]";
  });
}
