declare const MOTHTRAP_BROWSER: boolean | undefined;

/**
 * True only in the browser build, which has a size limit. The build removes the
 * code that only Node needs. The option `define` of tsdown sets this value.
 */
export const BROWSER: boolean = typeof MOTHTRAP_BROWSER !== "undefined";
