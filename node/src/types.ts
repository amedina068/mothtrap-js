import type { BaseOptions } from "@mothtrap/core";

export type {
  BaseOptions,
  Breadcrumb,
  BreadcrumbType,
  CaptureContext,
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

/** The request body policy of PROTOCOL.md, section 10. */
export type RequestBodyPolicy = "never" | "small" | "always";

/**
 * What the SDK does after it reported an uncaught exception or an unhandled
 * rejection:
 *
 * - "node": the behavior of Node with no handler. The process exits with
 *   code 1, unless the app has its own handler or the --unhandled-rejections
 *   mode of Node keeps the process alive.
 * - "always": the process exits with code 1.
 * - "never": the process does not exit.
 */
export type ExitMode = "node" | "always" | "never";

export interface NodeOptions extends BaseOptions {
  /** The base URL of the Mothtrap instance. Default: MOTHTRAP_URL. */
  url?: string;
  /** The server key of the project (mts_..., or rbs_... from an older server). Default: MOTHTRAP_KEY. */
  key?: string;
  /** Default: MOTHTRAP_ENVIRONMENT, else NODE_ENV, else "production". */
  environment?: string;
  /** Default: MOTHTRAP_RELEASE. */
  release?: string;
  /** The server_name of the events. false sends no server_name. Default: the host name. */
  serverName?: string | false;
  /** Send user.ip_address from the address of the request. Default: false. */
  sendUserIp?: boolean;
  /** The time limit of one request, in milliseconds. Default: 5000. */
  timeout?: number;
  /** Install the uncaughtException and unhandledRejection handlers. Default: true. */
  globalHandlers?: boolean;
  /** What the SDK does after an uncaught error. Default: "node". */
  exitMode?: ExitMode;
  /** The time limit of the flush before the process exits, in milliseconds. Default: 2000. */
  shutdownTimeout?: number;
  /** Frame paths are relative to this folder. Default: process.cwd(). */
  projectRoot?: string;
  /** Path prefixes. A frame that matches gets in_app true. */
  inAppInclude?: string[];
  /** Path prefixes. A frame that matches gets in_app false. */
  inAppExclude?: string[];
  /** The source lines before and after each frame line, from 0 to 5. Default: 5. */
  contextLines?: number;
  /** The request body policy. Default: "never". */
  requestBody?: RequestBodyPolicy;
  /** More request header names to send. */
  requestHeaders?: string[];
  /** Compress a body larger than 1 KiB with gzip. Default: true. */
  compress?: boolean;
  /** The most events that wait to send. The SDK drops a new event when the queue is full. Default: 100. */
  maxQueueSize?: number;
  /** Log each send and each dropped event to the console. Default: false. */
  debug?: boolean;
}
