# Changelog

All notable changes to `@rustybar/browser` are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - Unreleased

### Added

- `init`, `captureException`, `captureMessage` with templates, `addBreadcrumb`, `setUser`, `setTag`, `setTags`, `setContext`, `setExtra`, `setFingerprint`, `setTransaction`, `flush` and `close`.
- The `error` and `unhandledrejection` handlers. The handlers of the app still run.
- A stack parser for V8, SpiderMonkey and JavaScriptCore. The frames are newest first. The file has no query string.
- Breadcrumbs for the console, `fetch`, `XMLHttpRequest`, navigation and clicks.
- The transport of protocol 1.0: a `text/plain` request with the key in the query (no preflight), batches of 20 events or 5 seconds, `keepalive` on page hide with a 60 KiB cap, retries with full jitter, `Retry-After`, `Rustybar-Rate-Limits`, a split on `413`, and the turn-off after a key refusal.
- The privacy defaults: the user id only, the page URL with no query string, and `[Filtered]` for sensitive keys.
- `sampleRate`, `beforeSend`, `beforeBreadcrumb`, `ignoreErrors`, `allowUrls`, `denyUrls` and `maxEventsPerPage`.
- ESM, CommonJS and IIFE builds with types.

### Security

- A server key (`rbs_`) turns the SDK off. The SDK logs one error and sends nothing, so the key does not go into the query string and the server logs. Before, the SDK logged a warning and sent the key.
