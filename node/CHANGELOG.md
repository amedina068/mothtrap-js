# Changelog

All notable changes to `@mothtrap/node` are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.1] - 2026-12-23

### Changed

- The first version that `release.yml` publishes to npm with trusted publishing (OIDC) and provenance. The code does not change.
- The README does not mention the Sentry SDKs. Mothtrap v0.9.0 and later accept only the Mothtrap SDKs.

## [0.4.0] - 2026-12-21

### Added

- The first version of `@mothtrap/node`, the Mothtrap SDK for Node.js 18 and later. It releases with `@mothtrap/browser`, `@mothtrap/vue` and `@mothtrap/react`, with the same version.
- `init(options)` with the option names of `@mothtrap/browser`. The SDK reads `MOTHTRAP_URL`, `MOTHTRAP_KEY`, `MOTHTRAP_ENVIRONMENT` and `MOTHTRAP_RELEASE`, and the old names `RUSTYBAR_*` with one warning. The SDK name is `mothtrap.javascript.node`, with the package `npm:@mothtrap/node`.
- `captureException`, `captureMessage` with templates, `addBreadcrumb`, `setUser`, `setTag`, `setTags`, `setContext`, `setExtra`, `setFingerprint`, `setTransaction`, `withScope`, `flush` and `close`.
- The `uncaughtException` and `unhandledRejection` handlers. By default, the SDK sends the error, prints it, sends the queue with a time limit (`shutdownTimeout`) and exits with code 1, as Node does with no handler. The option `exitMode` (`node`, `always` or `never`) changes this behavior.
- The queue goes out when the event loop is empty (`beforeExit`). The timers of the SDK do not keep the process alive.
- Node stack frames: `abs_path`, `file` relative to `projectRoot`, the line, the column and the function. A `file://` URL becomes a path. An in-app frame gets its source lines from disk, from files of 1 MiB or less. The options `inAppInclude` and `inAppExclude` set `in_app`. With no rule, the server applies its rule.
- `server_name` and the contexts `runtime`, `os` and `app`.
- Linked errors of protocol 1.3 (PROTOCOL.md, section 10). The SDK follows `error.cause` (source `cause`) and the members of an `AggregateError` (source `errors[<index>]`), depth first, at most 10 errors. Each linked error has `mechanism.type` `chained`, `exception_id` and `parent_id`. An `AggregateError` has `is_exception_group` true.
- The contract driver `node` runs the scenarios `exception_chain_source` and `exception_group` of `protocol-v1.3.0`.
- `requestHandler()` and `errorHandler()` for Express and Connect, and `wrapRequestHandler()` for `node:http`. Each request runs in its own scope with `AsyncLocalStorage`, so the breadcrumbs and the user of one request do not go into another request.
- The transport of protocol 1.3: the key in the `Authorization` header, `Mothtrap-Protocol: 1.3`, gzip for a body larger than 1 KiB, batches of 50 events or 1 MiB, `Retry-After`, `Mothtrap-Rate-Limits`, 3 retries, one split on `413` and a queue of at most `maxQueueSize` events.
- The option `debug` logs each capture, each dropped event and each answer of the server.

### Security

- The URL must use `https://`. The SDK accepts `http://` only for an internal host, as PROTOCOL.md section 2 says.
- The request data has only the headers of the allow list, no cookies, no query string in the URL and no body. `X-Forwarded-For` and `user.ip_address` need `sendUserIp`.
- With `scrub`, the SDK removes a bearer token, a Mothtrap key, a JSON Web Token and a URL password from the source lines of the frames.
- The logs of the SDK never show the key.
