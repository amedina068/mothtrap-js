// The automatic breadcrumbs that a browser and Node share.

import { compact } from "./client";
import { cutString, type KeyRule, textOf } from "./serialize";
import type { Breadcrumb, ConsoleLevel, Level } from "./types";

const LEVELS: Record<ConsoleLevel, Level> = {
  debug: "debug",
  info: "info",
  log: "info",
  warn: "warning",
  error: "error",
};

/** The console methods of the option breadcrumbs.console. */
export function consoleMethods(
  option: boolean | ConsoleLevel[] = ["warn", "error"],
): ConsoleLevel[] {
  return option === true ? (Object.keys(LEVELS) as ConsoleLevel[]) : option || [];
}

/** The breadcrumb of one console call. */
export function consoleCrumb(method: ConsoleLevel, args: unknown[], rule: KeyRule): Breadcrumb {
  const parts = args
    .slice(0, 20)
    .map((arg) =>
      cutString(arg instanceof Error ? `${arg.name}: ${arg.message}` : textOf(arg, rule, true)),
    );
  return {
    type: "debug",
    category: "console",
    level: LEVELS[method],
    message: cutString(parts.join(" ")),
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
