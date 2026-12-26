/** The levels of protocol v1 (PROTOCOL.md, section 10). */
export type Level = "debug" | "info" | "warning" | "error" | "critical" | "fatal";

/** A method of the console that makes breadcrumbs. */
export type ConsoleLevel = "debug" | "info" | "log" | "warn" | "error";

export interface Frame {
  function?: string;
  file?: string;
  abs_path?: string;
  line?: number;
  column?: number;
  in_app?: boolean;
  /** The source lines around the line of the frame. */
  context?: { pre?: string[]; line?: string; post?: string[] };
}

export interface Mechanism {
  type: string;
  handled?: boolean;
  synthetic?: boolean;
  data?: Record<string, unknown>;
  /** Protocol 1.3: the attribute of the parent that holds this exception, for example `cause` or `errors[0]`. */
  source?: string;
  /** Protocol 1.3: the position of this exception in the list, from 0. */
  exception_id?: number;
  /** Protocol 1.3: the `exception_id` of the parent exception. */
  parent_id?: number;
  /** Protocol 1.3: true for an `AggregateError`. */
  is_exception_group?: boolean;
}

/** Protocol 1.4: the debug id of a JavaScript file in the stack. */
export interface DebugImage {
  type: "sourcemap";
  /** The `abs_path` of the frames of the file. */
  code_file: string;
  debug_id: string;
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

/** The user of an event. Each field that the app gives goes out, also its own fields. */
export interface User {
  id?: string | number | undefined;
  email?: string | undefined;
  username?: string | undefined;
  name?: string | undefined;
  ip_address?: string | undefined;
  data?: Record<string, unknown> | undefined;
  /** Each other field goes into `data`. */
  [field: string]: any;
}

/** The request of the event (PROTOCOL.md, section 10, "request"). */
export interface RequestData {
  method?: string;
  url?: string;
  query?: Record<string, string | string[]> | string;
  headers?: Record<string, string>;
  body?: unknown;
  body_omitted?: "policy" | "too_large" | "binary" | "not_read";
}

/** The W3C trace ids of the incoming request. */
export interface Trace {
  trace_id: string;
  span_id?: string;
  parent_span_id?: string;
}

export interface MothtrapEvent {
  timestamp: string;
  level: Level;
  platform: string;
  message?: { formatted: string; template?: string; params?: unknown[] };
  exceptions?: ExceptionValue[];
  logger?: string;
  transaction?: string;
  server_name?: string;
  release?: string;
  dist?: string;
  environment?: string;
  user?: User & { infer_ip?: boolean };
  request?: RequestData;
  breadcrumbs?: Breadcrumb[];
  contexts?: Record<string, Record<string, unknown>>;
  trace?: Trace;
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
  fingerprint?: string[];
  /** Protocol 1.4: the debug ids that find the source maps of the event. */
  debug_meta?: { images: DebugImage[] } | undefined;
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
  /** The stack of a thrown value that is not an Error. @internal */
  stack?: string;
}

export interface EventHint {
  originalException?: unknown;
}

export interface SdkInfo {
  name: string;
  version: string;
  integrations?: string[];
  packages?: { name: string; version?: string }[];
}

/** The options that the browser SDK and the Node SDK share. */
export interface BaseOptions {
  environment?: string;
  release?: string;
  dist?: string;
  /** The share of events to send, from 0 to 1. Default: 1. */
  sampleRate?: number;
  beforeSend?: (event: MothtrapEvent, hint: EventHint) => MothtrapEvent | null | undefined;
  beforeBreadcrumb?: (breadcrumb: Breadcrumb) => Breadcrumb | null | undefined;
  /** Drop an error when its "Type: message" contains the string or matches the pattern. */
  ignoreErrors?: (string | RegExp)[];
  /** Drop the events of a transaction. A string is the full name, and * in it is each text. */
  ignoreTransactions?: (string | RegExp)[];
  /** Drop the events with a lower level. Default: none. */
  minLevel?: Level;
  /** Write one line to the console for each event that does not go out, with the cause. Default: false. */
  debug?: boolean;
  /** Tags for each event. A tag of a scope or of a capture wins. */
  tags?: Record<string, string | undefined>;
  /** Send the own fields of an error in contexts.exception, but no request, response, header or body. Default: false. */
  sendErrorProperties?: boolean;
  /**
   * The most frames of a stack. The SDK sets Error.stackTraceLimit when its value
   * is a smaller number. false changes nothing. Default: 50 in a browser, 20 in Node.
   */
  stackTraceLimit?: number | false;
  /** Default: 50. Maximum: 100. */
  maxBreadcrumbs?: number;
  /** Add the IP address of the request to the user. Default: true. */
  sendUserIp?: boolean;
  /**
   * Node: send the email of the user that the SDK finds on the request. It does not
   * change the user of setUser(). In a browser, it has no effect. Default: false.
   */
  sendUserEmail?: boolean;
  /**
   * Node: send the names of the user that the SDK finds on the request. It does not
   * change the user of setUser(). In a browser, it has no effect. Default: false.
   */
  sendUserName?: boolean;
  /** false turns off all sends. Default: true. */
  enabled?: boolean;
  /** The time limit of one request, in milliseconds. */
  timeout?: number;
  /**
   * The length of the outage pause, in milliseconds. After a send that failed,
   * the SDK drops the events and opens no connection for this time. Default: 60000.
   */
  outagePause?: number;
  /**
   * The most events that wait to send, retries included. The SDK drops a new
   * event when the queue is full. Default: 100.
   */
  maxQueueSize?: number;
  /**
   * The most bytes of the events that wait to send, retries included. Default:
   * 2 MiB in a browser, 10 MiB in Node.
   */
  maxQueueBytes?: number;
  /** Replace the values of sensitive keys with [Filtered]. Default: true. */
  scrub?: boolean;
  /** Key names that the scrub does not filter. The comparison ignores upper case, - and _. */
  scrubAllow?: string[];
  /** A function that sends the requests. Default: the global fetch in a browser, node:http in Node. */
  fetch?: typeof fetch;
  /** Used by framework packages, for example @mothtrap/vue. */
  sdk?: SdkInfo;
}
