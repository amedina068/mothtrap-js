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

// The values of a format, for example console.error("password=%s", value). Then the rules see
// the key and its value together.
const FORMAT = /%%|%[sdifjoO]/g;

/** The breadcrumb of one console call. In Node, it runs no code of the app. */
export function consoleCrumb(method: ConsoleLevel, args: unknown[], rule: KeyRule): Breadcrumb {
  const guard = !BROWSER && rule !== sendAll;
  const clean = (text: string) => cutString(!BROWSER && guard ? hideSecrets(text, rule) : text);
  const list = args.slice(0, 20);
  const read = (arg: unknown): string => {
    const text =
      errorText(arg, "auto")?.join(": ") ?? textOf(arg, rule, "auto", guard, MAX_MESSAGE);
    // The rules for the values read a text before the cut. Else they miss a secret at the cut.
    return !BROWSER && text.length > MAX_MESSAGE ? clean(text.slice(0, MAX_READ)) : text;
  };
  if (!BROWSER && list.length > 1 && typeof list[0] === "string") {
    const [format] = list.splice(0, 1) as [string];
    const text = format
      .slice(0, MAX_READ)
      .replace(FORMAT, (sign) => (sign === "%%" || !list.length ? sign : read(list.shift())));
    list.unshift(text);
  }
  let message = "";
  for (const arg of list) {
    if (message.length > MAX_MESSAGE) break;
    message += (message && " ") + read(arg);
  }
  return { type: "debug", category: "console", level: LEVELS[method], message: clean(message) };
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
