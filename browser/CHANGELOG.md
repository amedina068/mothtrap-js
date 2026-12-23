# Changelog

All notable changes to `@rustybar/browser` are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.1] - 2026-12-23

### Changed

- The first version that `release.yml` publishes to npm with trusted publishing (OIDC) and provenance. The code does not change.
- The `<script>` snippet and the hash commands of the README name `0.4.1`.

## [0.4.0] - 2026-12-21

### Added

- The SDK speaks protocol 1.3 (`protocol=1.3` in the query). An event with linked errors holds them as a tree (PROTOCOL.md, section 10). Each linked error has `mechanism.type` `chained`, `exception_id`, `parent_id` and `source`. The source of a cause is `cause`.
- The SDK sends the members of an `AggregateError`, with the source `errors[<index>]`. The `AggregateError` has `mechanism.is_exception_group` true, also with no members. The list keeps the first 10 errors of a depth-first walk.
- The types have the protocol 1.3 fields of `Mechanism`: `source`, `exception_id`, `parent_id` and `is_exception_group`.
- The types have the protocol fields that a server SDK sends: `server_name` and `trace` in `MothtrapEvent`, `context` in `Frame`, and `method`, `query`, `body` and `body_omitted` in the new type `RequestData`. The new type `BaseOptions` has the options that `@mothtrap/browser` and `@mothtrap/node` share.

### Changed

- A cause that is not an `Error` is now a linked error with `mechanism.type` `chained` and `synthetic` true. Before, it had a copy of the mechanism of the first error.
- The contract suite uses the `mothtrap-protocol` tag `protocol-v1.3.0` (`.protocol-ref`). The browser driver runs the scenarios `exception_chain_source` and `exception_group`.
- The build is 0.11 KiB larger (gzip), because of the AggregateError members and the 1.3 fields.
- The code that does not use the browser moved to the private workspace `core`, so `@mothtrap/node` can use the same code. The build bundles this code, so the package has no new dependency. The API and the behavior do not change. The build is 0.10 KiB larger (gzip).

## [0.3.0] - 2026-12-18

### Added

- The SDK handles `403 origin_not_allowed` from Mothtrap v0.6 and later. The browser key has a list of allowed origins, and the origin of the page is not in it. The SDK turns off for this page, drops the events that wait to send and does not retry. It logs one error with the origin of the page and tells you to add the origin on the Keys page of Mothtrap. A server older than v0.6.0 never sends this code.
- The SDK reads the answer of the `keepalive` request on page hide. A refusal of the key or the origin turns the SDK off, as after a normal request. `sendBeacon` gives no answer.

### Changed

- The contract suite uses the `mothtrap-protocol` tag `protocol-v1.2.0` (`.protocol-ref`), and the browser driver runs the scenario `browser_origin_not_allowed`.

## [0.2.0] - 2026-12-17

### Changed

- rustybar is now Mothtrap. The package `@rustybar/browser` is now `@mothtrap/browser`. Version 0.1.0 was never on npm, so no published package changes its name.
- The IIFE build is now `dist/mothtrap.iife.js`, and its global is `Mothtrap`. Before, the build was `dist/rustybar.iife.js` with the global `Rustybar`.
- The type `RustybarEvent` is now `MothtrapEvent`.
- The SDK name in each batch is now `mothtrap.javascript.browser`, with the package `npm:@mothtrap/browser`.
- The console prefix of the SDK errors is now `[mothtrap]`.
- The README and the error messages give the new key prefixes: `mtp_` for a browser key and `mts_` for a server key.

### Added

- The SDK speaks protocol 1.1. The request has `protocol=1.1` in the query. The request has no custom header, so it stays a "simple" request with no preflight, and it works with each server from v0.4.0.
- The SDK reads the protocol version of the server from `Mothtrap-Protocol`, or from the old name `Rustybar-Protocol`.
- The SDK reads the rate limit header `Mothtrap-Rate-Limits`. If the answer does not have it, the SDK reads the old name `Rustybar-Rate-Limits`. A server older than Mothtrap v0.5.0 sends only the old name.
- A server key with the prefix `mts_` turns the SDK off, the same as a key with `rbs_`. The SDK accepts a browser key with `mtp_` or `rbp_`.

## [0.1.0] - 2026-12-17

### Added

- `init`, `captureException`, `captureMessage` with templates, `addBreadcrumb`, `setUser`, `setTag`, `setTags`, `setContext`, `setExtra`, `setFingerprint`, `setTransaction`, `flush` and `close`.
- The `error` and `unhandledrejection` handlers. The handlers of the app still run.
- A stack parser for V8, SpiderMonkey and JavaScriptCore. The frames are newest first. The file has no query string.
- Breadcrumbs for the console, `fetch`, `XMLHttpRequest`, navigation and clicks.
- The transport of protocol 1.0: a `text/plain` request with the key in the query (no preflight), batches of 20 events or 5 seconds, `keepalive` on page hide with a 60 KiB cap, retries with full jitter, `Retry-After`, `Rustybar-Rate-Limits`, a split on `413`, and the turn-off after a key refusal.
- The privacy defaults: the user id only, the page URL with no query string, and `[Filtered]` for sensitive keys.
- `sampleRate`, `beforeSend`, `beforeBreadcrumb`, `ignoreErrors`, `allowUrls`, `denyUrls` and `maxEventsPerPage`.
- ESM, CommonJS and IIFE builds with types.
- The option `breadcrumbs.urlQuery`. It keeps the query string in the URLs of the `fetch` and `XMLHttpRequest` breadcrumbs. With `scrub`, sensitive parameters get `[Filtered]`.

### Security

- A server key (`rbs_`) turns the SDK off. The SDK logs one error and sends nothing, so the key does not go into the query string and the server logs. Before, the SDK logged a warning and sent the key.
- The `fetch` and `XMLHttpRequest` breadcrumbs keep only the origin and the path of the URL. Before, they kept the query string, the fragment and the user info, with tokens and signed URLs.
- The `fetch` wrapper never throws into the page. Before, an input with no `url` property, for example an object with `toString` or `location`, gave a `TypeError` after the real request. The `XMLHttpRequest` wrappers also catch their own errors.
- Console breadcrumbs and thrown values that are not an `Error` go through `normalize()` before `JSON.stringify`. Thus `scrub` filters their sensitive keys, and a large value costs no more than the budget. Before, a 44 MB rejection reason blocked the main thread for 650 ms.
- The `Referer` and the `abs_path` of each frame have no query string and no fragment.
- The README tells how to use Subresource Integrity or a self-hosted copy for the IIFE build, and which Content Security Policy sources the SDK needs. It says that a browser key is public and can be abused by design, and how to limit that.

### Fixed

- The README gives the limit for each client address of rustybar v0.4.0 (`RUSTYBAR_BROWSER_RATE_LIMIT`). It marks the allowed origins and `origin_not_allowed` as rustybar v0.5. It names the SDK `rustybar.javascript.browser`. The `<script>` snippet has no example hash, and the README tells how to get the real hash.
- A `Retry-After` of more than one hour waits one hour. Before, a value of more than 2^31-1 ms sent the retry at once.
- On page hide, a keepalive request that the browser refuses later, for example when the keepalive quota is full, falls back to `navigator.sendBeacon`. Before, the SDK lost the events.
