// The automatic breadcrumbs that a browser and Node share.

import { compact } from "./client";
import { BROWSER } from "./runtime";
import { hideSecrets } from "./secrets";
import { cutString, errorText, type KeyRule, listOf, sendAll, textOf } from "./serialize";
import type { Breadcrumb, ConsoleLevel, Level } from "./types";

const LEVELS: Record<ConsoleLevel, Level> = {
  debug: "debug",
  info: "info",
  log: "info",
  warn: "warning",
  error: "error",
};

/** The characters of one value of a console call that the SDK reads. */
const MAX_READ = 8 * 1024;
/** The characters of a message. The SDK reads no value after them. */
const MAX_MESSAGE = 1024;

/** The console methods of the option breadcrumbs.console. */
export function consoleMethods(option: unknown = ["warn", "error"]): ConsoleLevel[] {
  // A JavaScript app can give one name, or a value that is not a name.
  return (Object.keys(LEVELS) as ConsoleLevel[]).filter(
    (name) => option === true || listOf(option).includes(name),
  );
}

const clean = (text: string, guard: boolean): string =>
  cutString(!BROWSER && guard ? hideSecrets(text) : text);

/** The breadcrumb of one console call. In Node, it runs no code of the app. */
export function consoleCrumb(method: ConsoleLevel, args: unknown[], rule: KeyRule): Breadcrumb {
  const guard = !BROWSER && rule !== sendAll;
  let message = "";
  for (const arg of args.slice(0, 20)) {
    if (message.length > MAX_MESSAGE) break;
    const text =
      errorText(arg, "auto")?.join(": ") ?? textOf(arg, rule, "auto", guard, MAX_MESSAGE);
    // The rules for the values read a text before the cut. Else they miss a secret at the cut.
    const long = !BROWSER && text.length > MAX_MESSAGE;
    message += (message && " ") + (long ? clean(text.slice(0, MAX_READ), guard) : text);
  }
  return {
    type: "debug",
    category: "console",
    level: LEVELS[method],
    message: clean(message, guard),
  };
}

/** The breadcrumb of one HTTP request. A request with no answer has no status. */
export function httpCrumb(
  category: string,
  data: { method: string; url: string; duration_ms?: number },
  status: number | undefined,
): Breadcrumb {
  return {
    type: "http",
    category,
    level: !status || status >= 500 ? "error" : status >= 400 ? "warning" : "info",
    data: compact({ ...data, status_code: status }),
  };
}
