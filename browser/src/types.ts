/** The levels of protocol v1 (PROTOCOL.md, section 10). */
export type Level = "debug" | "info" | "warning" | "error" | "critical" | "fatal";

export interface Frame {
  function?: string;
  file?: string;
  abs_path?: string;
  line?: number;
  column?: number;
  in_app?: boolean;
}

export interface Mechanism {
  type: string;
  handled?: boolean;
  synthetic?: boolean;
  data?: Record<string, unknown>;
}

export interface ExceptionValue {
  type?: string;
  message?: string;
  mechanism?: Mechanism;
  frames?: Frame[];
}

export type BreadcrumbType =
  "default" | "http" | "navigation" | "query" | "error" | "user" | "debug";

export interface Breadcrumb {
  timestamp?: string;
  type?: BreadcrumbType;
  category?: string;
  message?: string;
  level?: Level;
  data?: Record<string, unknown>;
}

export interface User {
  id?: string | number;
  email?: string;
  username?: string;
  name?: string;
  ip_address?: string;
  data?: Record<string, unknown>;
}

export interface MothtrapEvent {
  timestamp: string;
  level: Level;
  platform: string;
  message?: { formatted: string; template?: string; params?: unknown[] };
  exceptions?: ExceptionValue[];
  logger?: string;
  transaction?: string;
  release?: string;
  dist?: string;
  environment?: string;
  user?: User & { infer_ip?: boolean };
  request?: { url?: string; headers?: Record<string, string> };
  breadcrumbs?: Breadcrumb[];
  contexts?: Record<string, Record<string, unknown>>;
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
  fingerprint?: string[];
}

/** Values for one capture. They add to the values of the scope. */
export interface CaptureContext {
  level?: Level;
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
  contexts?: Record<string, Record<string, unknown>>;
  fingerprint?: string[];
  mechanism?: Mechanism;
  /** For captureMessage: the values of the {placeholders} of the template. */
  params?: Record<string, unknown>;
}

export interface EventHint {
  originalException?: unknown;
}

export type ConsoleLevel = "debug" | "info" | "log" | "warn" | "error";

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

export interface SdkInfo {
  name: string;
  version: string;
  integrations?: string[];
  packages?: { name: string; version?: string }[];
}

export interface Options {
  /** The base URL of the Mothtrap instance, for example https://errors.example.com. */
  url: string;
  /** The browser key of the project (mtp_..., or rbp_... from an older server). */
  key: string;
  environment?: string;
  release?: string;
  dist?: string;
  /** The share of events to send, from 0 to 1. Default: 1. */
  sampleRate?: number;
  beforeSend?: (event: MothtrapEvent, hint: EventHint) => MothtrapEvent | null | undefined;
  beforeBreadcrumb?: (breadcrumb: Breadcrumb) => Breadcrumb | null | undefined;
  /** Drop an error when its "Type: message" contains the string or matches the pattern. */
  ignoreErrors?: (string | RegExp)[];
  /** Send an error only when the URL of its newest frame matches. */
  allowUrls?: (string | RegExp)[];
  /** Drop an error when the URL of its newest frame matches. */
  denyUrls?: (string | RegExp)[];
  /** Default: 50. Maximum: 100. */
  maxBreadcrumbs?: number;
  /** Default: 100. */
  maxEventsPerPage?: number;
  /** Ask the server to fill user.ip_address from the client address. Default: false. */
  sendUserIp?: boolean;
  /** Send user.email. Default: false. */
  sendUserEmail?: boolean;
  /** Send user.username and user.name. Default: false. */
  sendUserName?: boolean;
  /** Compress with gzip. This adds a preflight. Default: false. */
  compress?: boolean;
  /** false turns off all sends. Default: true. */
  enabled?: boolean;
  /** The time limit of one request, in milliseconds. Default: 10000. */
  timeout?: number;
  /** Install the error and unhandledrejection handlers. Default: true. */
  globalHandlers?: boolean;
  breadcrumbs?: BreadcrumbOptions;
  /** Replace the values of sensitive keys with [Filtered]. Default: true. */
  scrub?: boolean;
  /** A fetch function for tests. Default: the global fetch. */
  fetch?: typeof fetch;
  /** Used by framework packages, for example @mothtrap/vue. */
  sdk?: SdkInfo;
}
