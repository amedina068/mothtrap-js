import type { BaseOptions, ConsoleLevel } from "@mothtrap/core";

export type {
  BaseOptions,
  Breadcrumb,
  BreadcrumbType,
  CaptureContext,
  ConsoleLevel,
  EventHint,
  ExceptionValue,
  Frame,
  Level,
  Mechanism,
  MothtrapEvent,
  RequestData,
  SdkInfo,
  Trace,
  User,
} from "@mothtrap/core";

export interface BreadcrumbOptions {
  /** true, false, or the console methods to record. Default: ["warn", "error"]. */
  console?: boolean | ConsoleLevel[];
  fetch?: boolean;
  xhr?: boolean;
  navigation?: boolean;
  clicks?: boolean;
  /**
   * Keep the query string in the URLs of the fetch and XHR breadcrumbs. With
   * scrub, sensitive parameters get [Filtered]. Default: false.
   */
  urlQuery?: boolean;
}

export interface Options extends BaseOptions {
  /** The base URL of the Mothtrap instance, for example https://errors.example.com. */
  url: string;
  /** The browser key of the project (mtp_..., or rbp_... from an older server). */
  key: string;
  /** Ask the server to add the address of the request, when setUser() gave no ip_address. Default: false. */
  sendUserIp?: boolean;
  /** Send an error only when the URL of its newest frame with a URL matches. */
  allowUrls?: (string | RegExp)[];
  /** Drop an error when the URL of its newest frame with a URL matches. */
  denyUrls?: (string | RegExp)[];
  /**
   * Drop the usual noise: "ResizeObserver loop", "Script error." with no file, and
   * the errors with all their URLs in a browser extension. Default: true.
   */
  defaultIgnores?: boolean;
  /** The most events that the page sends in one hour. Default: 100. */
  maxEventsPerPage?: number;
  /** Compress with gzip. This adds a preflight. Default: false. */
  compress?: boolean;
  /** The time limit of one request, in milliseconds. Default: 10000. */
  timeout?: number;
  /** Install the error and unhandledrejection handlers. Default: true. */
  globalHandlers?: boolean;
  /** false turns off all the automatic breadcrumbs. Default: all on. */
  breadcrumbs?: boolean | BreadcrumbOptions;
}
