// The uncaughtException and unhandledRejection handlers.
//
// A listener for one of these events changes the behavior of Node: Node does
// not exit any more. Thus, by default, the SDK does what Node does with no
// SDK. It reports the error, prints it, sends the queue with a time limit,
// then exits with code 1. If the app has a listener that keeps the process
// alive, the SDK does not exit either.
//
// For a rejection, the rule of Node depends on --unhandled-rejections:
//
// - throw (the default): if the app has no unhandledRejection listener, Node
//   raises the reason as an uncaught exception.
// - strict: Node always raises the reason as an uncaught exception first.
// - warn, none: a listener changes nothing.
// - warn-with-error-code: a listener removes the warning and the exit code.
//
// An uncaught exception goes to the uncaughtException listener of the SDK. So
// the SDK has its own unhandledRejection listener only when that listener
// changes nothing: in the modes warn and none, or while the app has one.

import { inspect } from "node:util";
import { isMainThread } from "node:worker_threads";
import type { CaptureContext } from "@mothtrap/core";
import type { ExitMode } from "./types";

interface Reporter {
  captureException(error: unknown, context?: CaptureContext): string | undefined;
  /** Sends the queue with no retry, before the process ends. */
  finish(timeoutMs: number): Promise<void>;
  /** Logs one line to the console. */
  warn(message: string): void;
}

/** The --unhandled-rejections mode of Node: throw (the default), strict, warn, none or warn-with-error-code. */
export function rejectionMode(): string {
  // A flag of the command line wins over NODE_OPTIONS.
  const flags = [...(process.env.NODE_OPTIONS ?? "").split(/\s+/), ...process.execArgv];
  let mode = "throw";
  flags.forEach((flag, index) => {
    const match = /^--unhandled[-_]rejections(?:=(.+))?$/.exec(flag);
    if (match) mode = match[1] ?? flags[index + 1] ?? mode;
  });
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

const REJECTION = "unhandledRejection";

/** Installs the handlers and returns the function that removes them. */
export function installHandlers(client: Reporter, mode: ExitMode, timeoutMs: number): () => void {
  const rejections = rejectionMode();
  let exiting = false;
  /** True when the app has no uncaughtException listener. */
  let alone = true;

  const exit = (error: unknown) => {
    exiting = true;
    const native = !isMainThread && alone;
    // With no SDK, the process is dead now. Do not run the rejection
    // listeners of the app, and let no other rejection stop the last send.
    process.off("removeListener", unwatch);
    process.removeAllListeners(REJECTION);
    process.on(REJECTION, () => {});
    // In a worker thread, the parent gets the error and prints it.
    if (isMainThread) print(error);
    const done = () => {
      if (!native) process.exit(1);
      // Node gives the error to the "error" event of the Worker.
      process.off("uncaughtException", onException);
      setImmediate(() => {
        throw error;
      });
    };
    const finish = () => void client.finish(timeoutMs).then(done, done);
    if (late) late = finish;
    else finish();
  };

  const captureRejection = (reason: unknown) =>
    client.captureException(reason, {
      mechanism: { type: "onunhandledrejection", handled: false },
    });

  // For a reason that is not an Error, Node raises an error with the text
  // "#<Object>". Only process.emit() gets the reason itself, also when no
  // listener exists. In the mode throw, Node calls it before it raises the
  // error. In the mode strict, Node calls it at once after the listeners.
  let raised: { reason: unknown } | undefined;
  /** In the mode strict: what runs after the capture of the reason. */
  let late: (() => void) | undefined;
  const { emit } = process;
  const spy = function (this: NodeJS.Process, ...args: unknown[]): boolean {
    if (args[0] !== REJECTION) return Reflect.apply(emit, this, args);
    if (late) {
      const next = late;
      late = undefined;
      captureRejection(args[1]);
      next();
    }
    if (rejections === "throw") raised = { reason: args[1] };
    const handled = Reflect.apply(emit, this, args);
    if (handled) raised = undefined;
    return handled;
  } as typeof emit;

  // The monitor runs before the listeners. So the SDK captures the crash before
  // a listener of the app does it as a handled error. The monitor also sees a
  // listener of the app that process.once() removes.
  const onMonitor = (error: unknown, origin?: string) => {
    alone = process.listeners("uncaughtException").every((listener) => listener === onException);
    const { reason } = raised ?? { reason: error };
    raised = undefined;
    if (exiting || process.hasUncaughtExceptionCaptureCallback()) return;
    if (origin !== REJECTION) {
      client.captureException(error, {
        level: "fatal",
        mechanism: { type: "onuncaughtexception", handled: false },
      });
    } else if (
      rejections === "strict" &&
      (error as { code?: unknown } | null)?.code === "ERR_UNHANDLED_REJECTION"
    ) {
      late = () => {};
    } else {
      captureRejection(reason);
    }
  };

  const onException = (error: unknown) => {
    if (exiting) return;
    if (mode === "always" || (mode === "node" && alone)) exit(error);
  };

  const onRejection = (reason: unknown) => {
    if (exiting) return;
    captureRejection(reason);
    if (mode === "always") exit(reason);
  };

  const own = () => process.listeners(REJECTION).filter((listener) => listener === onRejection);
  const watch = (event: string | symbol, listener: unknown) => {
    if (event === REJECTION && listener !== onRejection && !own().length) {
      process.prependListener(REJECTION, onRejection);
    }
  };
  const unwatch = (event: string | symbol) => {
    if (event === REJECTION && process.listenerCount(REJECTION) === own().length) {
      process.off(REJECTION, onRejection);
    }
  };

  process.prependListener("uncaughtExceptionMonitor", onMonitor);
  process.on("uncaughtException", onException);
  if (rejections === "warn" || rejections === "none") {
    process.prependListener(REJECTION, onRejection);
  } else if (rejections !== "warn-with-error-code") {
    process.emit = spy;
  }
  if (rejections === "throw" || rejections === "warn-with-error-code") {
    if (process.listenerCount(REJECTION)) process.prependListener(REJECTION, onRejection);
    process.on("newListener", watch);
    process.on("removeListener", unwatch);
  }
  if (rejections === "warn-with-error-code" && !process.listenerCount(REJECTION)) {
    client.warn(
      "Node runs with --unhandled-rejections=warn-with-error-code. In this mode, the SDK sends an unhandled rejection only when the app has its own unhandledRejection listener. Now the app has none.",
    );
  }
  return () => {
    // If another library changed process.emit later, the function stays and does nothing.
    if (process.emit === spy) process.emit = emit;
    process.off("removeListener", unwatch);
    process.off("newListener", watch);
    process.off(REJECTION, onRejection);
    process.off("uncaughtException", onException);
    process.off("uncaughtExceptionMonitor", onMonitor);
  };
}
