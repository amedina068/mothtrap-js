# Changelog

All notable changes to `@mothtrap/browser` are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.9.2] - 2026-12-28

### Fixed

- `captureMessage()` with a very large template could stop the page for many seconds. It now reads the first 16,000 characters and fills the first 100 places. The other places stay, for example `{name}`.

## [0.9.1] - 2026-12-28

### Changed

- Only the version changes. All the Mothtrap packages for JavaScript have one version.

## [0.9.0] - 2026-12-26

### Added

- The SDK sends the debug ids of the JavaScript files in the stack (protocol 1.4). Then Mothtrap v0.12.0 or later finds a source map with no release. The plugin `@mothtrap/vite` puts the ids into your build. With no debug id in the build, the events do not change.

## [0.8.0] - 2026-12-24

### Changed

- CAUTION: Each field that your code gives to `setUser()` now goes out: `email`, `username`, `name`, `ip_address` and your own fields, for example `phone` or `first_name`. Before, the SDK removed these fields without `sendUserEmail`, `sendUserName` or `sendUserIp`. It changed a phone number, an address and a birth date to `[Filtered]`.
- The events now have the IP address of the client by default. To turn it off, set `sendUserIp: false`.
- `setUser(null)` removes your user, and the event keeps the IP address of the request.
- Before you upgrade, read each call of `setUser()` in your code. If a field must not go to Mothtrap, do not give it.
- Credentials in the user are still `[Filtered]`, for example `password` and `api_token`, also in nested fields.
- `sendUserEmail` and `sendUserName` have no effect in a browser. You can remove them.
- CAUTION: Do not give a full row of a database to `setUser()`. If the row is a plain object, each column goes out. Select the fields, for example `setUser({ id: row.id, username: row.username })`.
- If you give an object of a class to `setUser()`, only its `id` goes out. With `debug`, the console tells it. To send more fields, give a plain object.
- The `id` of the user goes out as a string. If `beforeSend` compares `event.user.id` with a number, change it. The server already stored a string.
- An object in `name`, for example `{ first, last }`, goes into `user.data`.
- The build is 0.35 KiB smaller (gzip).

## [0.7.1] - 2026-12-24

### Security

- A secret after an empty parameter does not go out. Before, the SDK sent `hunter2` of `url="https://h.test/reset?token=" password="hunter2"`. A usual text after an empty parameter stays as it is.

### Fixed

- A text in the message of an error can no longer make a frame. If the message of an error has the form of a frame, its issue gets new frames, so Mothtrap can make a new issue.
- Half of an emoji in a text or in a key becomes U+FFFD. Before, the server refused the whole batch, and the good events in it were lost. A cut of a long text does not divide an emoji.
- If the page has a read-only `console`, `fetch`, `XMLHttpRequest` or `history`, the other parts of the SDK work. Before, `init` failed.
- The event of a `SuppressedError`, which a `using` block can throw, has its two errors.
- A hook that throws writes one line to the console. Before, it wrote one line for each new text.
- `scrub` sends usual names that have `ssn` or `dsn` in the middle, for example `classname`, `businessname` and `kidsname`. It still filters `ssn`, `user_ssn`, `userssn`, `ssnNumber` and `dsn`.
- A click in a form with a field that has the name `id` or `tagName` makes a correct breadcrumb and no error.

## [0.7.0] - 2026-12-24

### Changed

- The SDK drops the usual noise by default: `ResizeObserver loop` messages, `Script error.` with no file, and errors with all their URLs in a browser extension. To send these errors as before, set `defaultIgnores: false`. An app that runs in a browser extension must set it.
- `init` sets `Error.stackTraceLimit` to 50, if its value is a smaller number. The events have more frames, so Mothtrap can make new issues for some errors. To keep the old limit, set `stackTraceLimit: false`.
- A string that the page throws has a frame with its file and its line. Mothtrap can make new issues for these errors.
- `scrub` does not filter these usual names any more: `author` (also with an ending, for example `authors` or `authority`), `boarding_pass`, and `token` or `session` before `count`, `limit`, `lifetime`, `minutes` or `seconds`.
- `scrub` filters more names: `passcode`, `access_code`, `otp_code`, `pin_code`, `security_code`, `verification_code`, `recovery_code`, `license_key`, `credential`, `jwt`, `bearer`, `dsn`, `sid`, `sessid`, `sig`, `clave` and `contrasena`. In a URL, it also filters `key`.
- If a pattern of an option is not valid, the SDK writes one line at the start and ignores this pattern. An empty text is valid only in `allowUrls`, where it matches each URL as before.
- An option with a wrong type cannot turn the SDK off. The SDK writes one line, or uses the default.
- A console breadcrumb has at most 1,024 characters.
- If the events do not fit in one request when the page goes away, each event keeps only its 10 newest frames.
- Some log lines have a shorter text.
- The build is 1.5 KiB larger (gzip). Its budget is now 12.5 KiB.

### Added

- `ignoreTransactions` drops the events of a transaction, for example `/preview/*`.
- `minLevel` drops the events with a lower level.
- `tags` gives tags to each event.
- `scrubAllow` gives the exact names of keys that `scrub` does not filter.
- `sendErrorProperties` sends all the own fields of an error.
- `debug` writes one line for each event that does not go out, with the cause. It also writes a line when `enabled` is `false`.
- The context `exception` has the fields `code`, `errno`, `syscall`, `status` and `statusCode` of an error, when the value is short.
- `setUser` keeps the fields that the protocol does not have, for example `plan`. They go into `user.data`. Before, they were lost. The fields with personal data have their own rules: see "Choose what to report" in the README.

### Fixed

- `allowUrls` and `denyUrls` use the newest frame that has a URL. Before, an error in `JSON.parse` or in a `Promise` was not in the filter, because its newest frame has no URL. Thus these options can now drop such an error.
- An event of more than 1 MiB first loses the data that the SDK adds by itself, and then `extra`. Before, it lost `extra` first.
- The SDK makes a safe event id also on a page with no HTTPS.
- A log line of the SDK cannot start itself again, when the console of the app captures an event.

## [0.6.0] - 2026-12-24

### Added

- `breadcrumbs: false` turns off all the automatic breadcrumbs. Before, it had no effect.
- One log line when the server refuses an event, with the status and the code. The README has the fix for each code. Before, the event was lost with no line.
- One log line when `init` runs in a worker. The SDK does not run there.
- One log line when `init` has no `url` or no `key`. Before, the line was a `TypeError` of the SDK.
- The README tells how to upload source maps, and how to send the errors of a worker from the page.

### Changed

- `maxEventsPerPage` is a limit for one hour, not for the life of the page. At the limit, the SDK writes one line. Before, a page that stayed open sent nothing more after 100 events, with no line.
- A thrown value that is not an `Error` has a more useful text. An `Event` gives its type and the URL of its target, and the error that it holds is a linked error. A `Response` or an `XMLHttpRequest` gives its status and its URL. These URLs have no query string. The titles of these issues change, so Mothtrap makes new issues for them.
- A `Map`, a `Set`, a `Headers`, a `FormData` or a `URLSearchParams` in extra, contexts or breadcrumb data keeps its entries, and the scrub filters its keys. A URL in a `Headers` has no query string. Before, it became `{}`.
- If `beforeSend` or `beforeBreadcrumb` returns a promise or something that is not an event or a breadcrumb, the SDK writes one line, and the value is lost. The SDK does not send the value of before the hook, because the hook can be the code that removes personal data. Before, the SDK sent an event with no data.
- `scrub` filters more keys: `pass`, `pin`, `otp` and the names that end with them as a word (`user_pass`, `cardPin`), and each name that contains `passphrase`, `signature`, `cvc`, `cc_number`, `cardnumber` or `encryption_key`. If the value of a normal key is now `[Filtered]`, for example `signature` or `pin`, give the key another name. With `breadcrumbs: { urlQuery: true }`, it also filters the parameter `code` of a URL.
- The build is 1.05 KiB larger (gzip). Its budget is now 11 KiB.

### Fixed

- An event has no frame of the wrappers of the SDK, also in a bundle and in a minified file. Thus `allowUrls` and `denyUrls` look at the code of the app. Before, `allowUrls` dropped the error of a failed `fetch`. The first frame of these events changes, so Mothtrap can make new issues for them.
- `close` and a second `init` keep a wrapper that other code added later to `fetch`, `console`, `XMLHttpRequest` or `history`. Before, they removed it, for example a wrapper that adds an authorization header.
- The breadcrumb of an `XMLHttpRequest` is in the event when the app captures the error in a listener of the request, for example with axios.
- A frame `at async <url>` with no function name has the correct file. Before, the file was `async https://...`.
- A pattern with the flag `g` in `ignoreErrors`, `allowUrls` or `denyUrls` matches each error. Before, it missed every second error.
- In Safari 15.2 and 15.3, the SDK sent no extra, no contexts and no breadcrumb data. This fault is also in 0.5.0. The SDK now uses only methods of ES2021.
- If `beforeBreadcrumb` throws, the SDK writes one line. Before, the breadcrumb was lost with no line.
- The text of an error, a symbol or a function name in extra counts in the limit of 256 KiB.
- If one field of an error or one value of extra throws when the SDK reads it, the SDK sends the other fields. Before, the event was lost or had less data.

## [0.5.0] - 2026-12-23

A Mothtrap server that is down, slow or behind a broken proxy does not affect the page.

### Added

- The outage pause (PROTOCOL.md, section 7). When a send fails and no retry remains, the SDK drops the events and opens no connection for 60 seconds. Then one request is the probe. The option `outagePause` sets the length. One log line gives the host, the cause and the length.
- The option `maxQueueBytes` (default 2 MiB) limits the bytes of the events that wait to send. The option `maxQueueSize` (default 100) sets the limit by count.
- One log line tells about a rate limit, and one about a full queue.
- The contract suite uses the `mothtrap-protocol` tag `protocol-v1.3.2` (`.protocol-ref`). The driver runs the scenarios `outage_*` with the capabilities `outage_pause` and `background_queue`.

### Changed

- The SDK sends one request at a time. Before, each full batch opened one more connection to a slow server.
- An answer that is not from Mothtrap starts a pause with no retry: a `2xx` or `3xx` with no valid body, or a `401`, `403`, `404` or `405` with no Mothtrap error code. A `5xx` that is not in the retry list does the same. Before, a `404` page of a proxy turned the SDK off for the page.
- The SDK does not follow a redirect.
- `timeout` is 10 seconds at most. `Retry-After` is one hour at most when the answer has no Mothtrap error code.
- A small `maxQueueSize` sends the queue when it has this count. Before, the queue waited for the timer and dropped events.
- `flush` resolves `false` at once when the next retry comes after its time limit.
- When the page goes away, the SDK sends the newest events that fit in 30 KiB, and closes the request after 3 seconds. Before, it used up to 60 KiB of the 64 KiB of the page, with no time limit. Then the browser refused the beacons of the app. The other events stay in the queue.
- When the page goes away, an event that is too large for this request goes out with only its newest breadcrumbs. An event that has more than about 29 KiB with no breadcrumbs waits for the usual batch, and is lost if the page closes first.
- A failed send of a page that goes away never starts a pause. If the page stays open, the events go back to the queue and the SDK sends them again with the same ids.
- `flush` also waits for the request of a page that goes away.
- The build is 2.25 KiB larger (gzip). Its budget is now 10 KiB.

### Fixed

- The time limit of a request covers the body of the answer, and the SDK reads 64 KiB at most. Before, a body with no end used the memory and the connection of the app with no limit.
- The limit of the queue counts the events that wait for a retry.
- The SDK does no work for an event that it drops, for example during a pause or after `429`. The app can capture the same error object again after the pause.
- A value with no text form, for example `Object.create(null)`, does not make a function of the SDK throw. This applies to `init(null)`, the scope functions, `beforeSend` and an error with a `message` that throws.
- A `beforeSend` or a `beforeBreadcrumb` that captures or logs does not call itself again.
- A typed array or an `ArrayBuffer` becomes its type and its size, for example `[Uint8Array 10000000]`. Before, 10 MB blocked the app for 2 seconds. One capture keeps 256 KiB of text at most from each value.
- A stack line with many parentheses does not take seconds.
- A key with a space, a line break or another bad character turns the SDK off with one setup line. The SDK also removes the key from each line that it logs. In v0.4.1, the text of an error can show the key.
- `captureException(null)` and a promise that is rejected with no reason make an event. Before, the SDK lost them.
- The text of `captureMessage` filters the sensitive keys in an object parameter. Before, only `params` had the filter. A text parameter with a sensitive name, for example `{password}`, is `[Filtered]` in the text and in `params`. Before, its value went out.
- A batch that the server refuses with `413` after the split writes one line. Before, the SDK dropped it in silence.
- The SDK sends a stack overflow that the app captures in each frame. Before, a capture that failed with a full stack marked the error as sent, so the SDK dropped it.
- A log of a reactive value of Vue in a render does not render the component again. A console breadcrumb runs no getter of an object.
- An `XMLHttpRequest` object with many requests makes one breadcrumb for each request.
- The `pagehide` handler encodes no event. Before, it encoded the batch again for each event that it dropped.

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
