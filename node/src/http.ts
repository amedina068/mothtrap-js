// Small helpers for HTTP servers, with no dependency on a framework:
//
// - requestHandler(): Express or Connect middleware. The rest of the request
//   runs in its own scope that holds the request.
// - errorHandler(): Express error middleware. It reports the error with the
//   request data, then gives the error to the next error middleware.
// - wrapRequestHandler(): wraps a request listener of node:http.

import { captureClient, getClient } from "./current";
import type { RequestLike } from "./request";

type Next = (error?: unknown) => void;

export interface ErrorHandlerOptions {
  /**
   * Returns true to report the error. Default: the error has no HTTP status,
   * or a status of 500 or more.
   */
  shouldHandle?: (error: unknown) => boolean;
}

/** The HTTP status of an error: status, statusCode or status_code. */
export function statusOf(error: unknown): number | undefined {
  if (error === null || typeof error !== "object") return undefined;
  const fields = error as { status?: unknown; statusCode?: unknown; status_code?: unknown };
  const status = Number(fields.status ?? fields.statusCode ?? fields.status_code);
  return Number.isInteger(status) ? status : undefined;
}

function serverError(error: unknown): boolean {
  const status = statusOf(error);
  return status === undefined || status >= 500;
}

/**
 * Express or Connect middleware. Add it before the routes. Each request gets
 * its own scope: the breadcrumbs, the user and the tags of one request do not
 * go into the events of another request.
 */
export function requestHandler(): (req: RequestLike, res: unknown, next: Next) => void {
  return function mothtrapRequestHandler(req, res, next) {
    const client = getClient();
    if (!client) {
      next();
      return;
    }
    client.withRequest(req, () => next(), res);
  };
}

/**
 * Express error middleware. Add it after the routes and before the other
 * error middleware. Express knows an error middleware by its 4 arguments.
 */
export function errorHandler(
  options: ErrorHandlerOptions = {},
): (error: unknown, req: RequestLike, res: unknown, next: Next) => void {
  const shouldHandle = options.shouldHandle ?? serverError;
  return function mothtrapErrorHandler(error, req, _res, next) {
    try {
      const client = shouldHandle(error) && captureClient();
      if (client) {
        client.captureRequest(req, () => {
          client.captureException(error, {
            mechanism: { type: "express.error_handler", handled: false },
          });
        });
      }
    } catch {
      // The next error middleware always gets the error.
    }
    next(error);
  };
}

/**
 * Wraps a request listener of node:http, for example
 * http.createServer(wrapRequestHandler(handler)). The handler runs in its own
 * scope that holds the request. An error that the handler throws, or a
 * rejected promise that it returns, goes to Mothtrap. Then the wrapper throws
 * the error again, so the behavior of the app does not change.
 */
export function wrapRequestHandler<Req extends RequestLike, Res, R>(
  handler: (req: Req, res: Res) => R,
): (req: Req, res: Res) => R {
  return function mothtrapRequestListener(this: unknown, req: Req, res: Res): R {
    const client = getClient();
    if (!client) return handler.call(this, req, res);
    const report = (error: unknown) =>
      // The client can stop the request first. This event still has the body.
      client.captureRequest(req, () => {
        client.captureException(error, {
          mechanism: { type: "http.request_handler", handled: false },
        });
      });
    const run = () => {
      try {
        const result = handler.call(this, req, res);
        if (result instanceof Promise) {
          return result.catch((error: unknown) => {
            report(error);
            throw error;
          }) as R;
        }
        return result;
      } catch (error) {
        report(error);
        throw error;
      }
    };
    return client.withRequest(req, run, res);
  };
}
