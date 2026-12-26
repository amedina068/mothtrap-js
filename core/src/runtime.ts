declare const MOTHTRAP_BROWSER: boolean | undefined;

/**
 * True only in the browser build, which has a size limit. The build removes the
 * code that only Node needs. The option `define` of tsdown sets this value.
 */
export const BROWSER: boolean = typeof MOTHTRAP_BROWSER !== "undefined";

/** The functions of the runtime. The Node SDK sets them, because this package imports no Node module. */
export const runtime: {
  isProxy: (value: unknown) => boolean;
  /** The path of a frame as the event has it. In Node, a file URL becomes a path. */
  pathOf: (path: string) => string;
  crypto?: Crypto;
} = {
  isProxy: () => false,
  pathOf: (path) => path,
};
