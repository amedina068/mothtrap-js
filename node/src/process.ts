// The uncaughtException and unhandledRejection handlers.
//
// A listener for one of these events changes the behavior of Node: Node does
// not exit any more. Thus, by default, the SDK does what Node does with no
// listener. It reports the error, prints it, sends the queue with a time
// limit, then exits with code 1. If the app has its own listener, Node does
// not exit, so the SDK does not exit either.

import { inspect } from "node:util";
import type { CaptureContext } from "@mothtrap/core";
import type { ExitMode } from "./types";

interface Reporter {
  captureException(error: unknown, context?: CaptureContext): string | undefined;
  flush(timeoutMs?: number): Promise<boolean>;
}

/** The --unhandled-rejections mode of Node: throw (the default), strict, warn, none or warn-with-error-code. */
export function rejectionMode(): string {
  const flags = [...process.execArgv, ...(process.env.NODE_OPTIONS ?? "").split(/\s+/)];
  let mode = "throw";
  for (const flag of flags) {
    const match = /^--unhandled-rejections=(.+)$/.exec(flag);
    if (match) mode = match[1]!;
  }
  return mode;
}

function print(error: unknown): void {
  try {
    const text = error instanceof Error ? inspect(error) : `Uncaught ${inspect(error)}`;
    process.stderr.write(`${text}\n`);
  } catch {
    // stderr is closed.
  }
}

function others(event: "uncaughtException" | "unhandledRejection", own: unknown): boolean {
  const listeners: unknown[] =
    event === "uncaughtException"
      ? process.listeners("uncaughtException")
      : process.listeners("unhandledRejection");
  return listeners.some((listener) => listener !== own);
}

/** Installs the handlers and returns the function that removes them. */
export function installHandlers(client: Reporter, mode: ExitMode, timeoutMs: number): () => void {
  let exiting = false;
  const exit = (error: unknown) => {
    if (exiting) return;
    exiting = true;
    print(error);
    const done = () => process.exit(1);
    client.flush(timeoutMs).then(done, done);
  };

  const onException = (error: unknown) => {
    if (exiting) return;
    client.captureException(error, {
      level: "fatal",
      mechanism: { type: "onuncaughtexception", handled: false },
    });
    if (mode === "always" || (mode === "node" && !others("uncaughtException", onException))) {
      exit(error);
    }
  };

  const onRejection = (reason: unknown) => {
    if (exiting) return;
    client.captureException(reason, {
      mechanism: { type: "onunhandledrejection", handled: false },
    });
    if (mode === "never") return;
    const node = rejectionMode();
    if (
      mode === "always" ||
      node === "strict" ||
      (node === "throw" && !others("unhandledRejection", onRejection))
    ) {
      exit(reason);
    } else if (node === "warn" || node === "warn-with-error-code") {
      print(reason);
      if (node === "warn-with-error-code") process.exitCode = 1;
    }
  };

  process.on("uncaughtException", onException);
  process.on("unhandledRejection", onRejection);
  return () => {
    process.off("uncaughtException", onException);
    process.off("unhandledRejection", onRejection);
  };
}
