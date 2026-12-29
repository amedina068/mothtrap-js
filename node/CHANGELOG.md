# Changelog

All notable changes to `@mothtrap/node` are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.9.2] - 2026-12-28

### Changed

- `scrub` now has the default rules of the Mothtrap server. Before, some secrets left the app, and only the server filtered them.
- The SDK now filters less text that is not a secret. For example, `password_policy`, `token_type` and the user name of a URL stay. If a body is JSON, a form or XML in a text, only the secret becomes `[Filtered]`, and not the full body.
- If another text body has a word such as `password`, the full body is `[Filtered]`, as before.
- An object with the name `auth`, `session` or `session_store` keeps its structure, as on the server. Before, the full object was `[Filtered]`. Its secret fields, for example `token` and the `id` of a session, are still `[Filtered]`.
- In your tags, `extra`, contexts and breadcrumbs, `scrub` now also reads the texts. Before, it read only the names of the keys.
- In `extra` and in contexts, a card number that is a number stays, because an id or a time can have the same form. In a body, it becomes `[Filtered]`.
- The rules of `scrub` have a limit for each event: about 200,000 characters, for all its texts together. After the limit, a value becomes `[Truncated]`, and `extra` comes last. The capture of 100 log texts in `extra` stays below the limit. The request has a limit of its own, so it cannot remove your `extra`.
- If a rule of `scrub` fails, the event still goes out, with `[Filtered]` in place of the value.
- `captureMessage()` fills the first 100 places of a template. The other places stay, for example `{name}`.

### Security

- A token that is the name of a parameter, for example in `/p?ghp_...`, is now `[Filtered]`.
- These secrets no longer go out: the webhook URLs of Slack, Discord, Telegram, Zapier, Make and the old Teams connector, the values of command options such as `--api-key x`, the hashes of passwords, and the text of an XML element such as `<password>x</password>`.
- If the route of Express tells that a part of the path is a secret, for example `/reset/:token`, this part of the URL becomes `[Filtered]`. A long token in the path also becomes `[Filtered]`.
- A private key with no end line, for example in a text that is cut or in a log with other text before each line, is now `[Filtered]` in `extra`, contexts, tags and breadcrumbs too.
- The message of a breadcrumb that you add has the same rules as the message of an error.

## [0.9.1] - 2026-12-28

### Fixed

- The secret of a webhook URL of a Microsoft Teams workflow or of Google Chat could go out, for example when JSON text had `\u0026` in place of `&`. In a text, the values of `sig`, `key` and `token` of these URLs are now `[Filtered]` in these forms too.

## [0.9.0] - 2026-12-26

### Added

- The SDK sends the debug ids of the JavaScript files in the stack (protocol 1.4). Then Mothtrap v0.12.0 or later finds a source map with no release. The plugin `@mothtrap/vite` puts the ids into your build. With no debug id in the build, the events do not change.

## [0.8.0] - 2026-12-24

### Changed

- CAUTION: Each field that your code gives to `setUser()` now goes out: `email`, `username`, `name`, `ip_address` and your own fields, for example `phone` or `first_name`. Before, the SDK removed these fields without `sendUserEmail`, `sendUserName` or `sendUserIp`. It changed a phone number, an address and a birth date to `[Filtered]`.
- The events now have the IP address of the client by default. To turn it off, set `sendUserIp: false`.
- `setUser(null)` removes your user, and the event keeps the IP address of the request.
- `sendUserIp` does not send the header `X-Forwarded-For` any more. If you want this header, add it to `requestHeaders`.
- Before you upgrade, read each call of `setUser()` in your code. If a field must not go to Mothtrap, do not give it.
- Credentials in the user are still `[Filtered]`, also in nested fields. The SDK now also finds them by the form of the value, for example a card number, a known token or the password of a URL.
- `sendUserEmail` and `sendUserName` apply only to a user that the SDK finds by itself. An `ip_address` that you give wins over the address of the request.
- CAUTION: Do not give a full row of a database to `setUser()`. If the row is a plain object, each column goes out. Select the fields, for example `setUser({ id: row.id, username: row.username })`.
- If you give an object of a class to `setUser()`, only its `id` goes out. With `debug`, the console tells it. To send more fields, give a plain object.
- The `id` of the user goes out as a string. If `beforeSend` compares `event.user.id` with a number, change it. The server already stored a string.
- An object in `name`, for example `{ first, last }`, goes into `user.data`.

### Added

- If your code gives no user, the SDK sends the `id` of `req.user`, for example the user of Passport in Express. It runs no code of your app, so it does not read a getter. For a Mongoose or Sequelize model, call `setUser({ id: String(req.user.id) })`. If the `id` of `req.user` is an email address, it goes out only with `sendUserEmail`. To send no user, call `setUser(null)` in the request.

### Security

- The full user info of a URL becomes `[Filtered]` in the user, in messages and in source lines. Before, only `user:password` after `://` did. The SDK now also finds `https://TOKEN@host`, `admin:PASSWORD@proxy:8080` and `//admin:PASSWORD@proxy`. It also finds a password with a `/` or an `@`.
- `postgres://app:PASSWORD@db` becomes `postgres://[Filtered]@db`. Before, the result was `postgres[Filtered]db`. If a message has such a URL, Mothtrap can make a new issue for it.
- The rules for a text also read a percent-encoded text, for example `next=https%3A%2F%2Fh.test%2F%3Ftoken%3DTOKEN`. If it has a secret, no part of it goes out.

## [0.7.1] - 2026-12-24

### Security

- A text in the message of an error no longer makes a frame. Before, if a client of the app put `at x (/app/.env:1:1)` on a new line of a message, the event had the lines of this file. If the message of an error has the form of a frame, its issue gets new frames, so Mothtrap can make a new issue.
- This has a limit: if the app makes a message shorter, or copies a stack from another place, a text can still make a frame. The SDK then opens only a source file.
- The SDK opens only files with the ending `js`, `mjs`, `cjs`, `jsx`, `ts`, `mts`, `cts`, `tsx`, `vue` or `svelte`. It opens no file in `/proc`, no network path, and no file in a folder with a name that starts with a point, for example `.git`. The usual folders of a build stay open, for example `.next` and `.output`.
- If the SDK cannot find the end of the message, the error has no source lines. An example is an app that puts a text before the message after the throw. An object of JSON with the fields of an error has no source lines either.
- A secret after an empty parameter does not go out. Before, the SDK sent `hunter2` of `url="https://h.test/reset?token=" password="hunter2"`. A usual text after an empty parameter stays as it is.

### Fixed

- Half of an emoji in a text or in a key becomes U+FFFD. Before, the server refused the whole batch, and the good events in it were lost. A cut of a long text does not divide an emoji.
- Two copies of the package in one process use the same client and the same scope, if only one copy calls `init`. Examples are the bundles of Next.js, and ESM with CommonJS. Two apps that each call `init` keep their own client. Only a copy that called `init` can close its client.
- If the app captures an error and no code called `init`, the console has one line. With `enabled: false`, it has none.
- The event of a `SuppressedError`, which a `using` block can throw, has its two errors.
- `scrub` sends usual names that have `ssn` or `dsn` in the middle, for example `classname`, `businessname` and `kidsname`. It still filters `ssn`, `user_ssn`, `userssn`, `ssnNumber` and `dsn`.
- `scrub` sends more usual names: `authentic`, `authenticity`, `possession`, `assessid`, `secretary`, `secretaria`, `secretario` and `secretariat`. It still filters `authentication`, `authenticity_token` and `secretary_token`.
- A hook that throws writes one line to the console. Before, it wrote one line for each new text.

## [0.7.0] - 2026-12-24

### Changed

- `init` sets `Error.stackTraceLimit` to 20, if its value is a smaller number. The events have more frames, so Mothtrap can make new issues for some errors. To keep the old limit, set `stackTraceLimit: false`.
- The events have automatic breadcrumbs: `console.warn`, `console.error` and the outgoing requests of `node:http`, `node:https` and `fetch`. They exist only inside a request or `withScope`, so a script, a worker thread or a cron job with no `withScope` has none. They never take the place of a breadcrumb of the app. To turn them off, set `breadcrumbs: false`.
- CAUTION: The text of each `console.warn` and `console.error` in a request now goes to Mothtrap as a breadcrumb. `scrub` filters the tokens with a known form, the card numbers and the values of the sensitive keys. It finds these keys in objects and in text, for example `"password":"x"` and `password=x`. Another secret in the text goes out. The README has the rule for `password: x`. To send no console text, set `breadcrumbs: { console: false }`.
- `scrub` applies the same rules to the text of an error and of a message. If a text has such a value, its issue has a new title, so Mothtrap can make a new issue. `ignoreErrors` reads the text before `scrub`.
- `scrub` does not filter these usual names any more: `author` (also with an ending, for example `authors` or `authority`), `boarding_pass`, and `token` or `session` before `count`, `limit`, `lifetime`, `minutes` or `seconds`.
- `scrub` filters more names: `passcode`, `access_code`, `otp_code`, `pin_code`, `security_code`, `verification_code`, `recovery_code`, `license_key`, `credential`, `jwt`, `bearer`, `dsn`, `sid`, `sessid`, `sig`, `clave` and `contrasena`. In a URL, it also filters `key`.
- If a pattern of an option is not valid, the SDK writes one line at the start and ignores this pattern.
- An option with a wrong type cannot turn the SDK off. The SDK writes one line, or uses the default. A wrong `requestBody` sends no body.
- Only the 10 newest in-app frames of each error have source lines. An app that set a higher `Error.stackTraceLimit` keeps the source lines for that number of frames.
- `scrub` filters more values in a text: `Basic` credentials, and a sensitive parameter of a URL, for example `?access_token=`.
- The debug lines use `console.log`. Before, they used `console.debug`.

### Added

- `ignoreTransactions` drops the events of a transaction, for example `GET /health*`.
- `minLevel` drops the events with a lower level.
- `tags` gives tags to each event.
- `scrubAllow` gives the exact names of keys that `scrub` does not filter.
- `sendErrorProperties` sends all the own fields of an error.
- `MOTHTRAP_ENABLED` and `MOTHTRAP_DEBUG` set the options `enabled` and `debug`.
- `debug` gives the exact cause for each event that does not go out. Before, one line gave a list of the possible causes.
- The context `exception` has the fields `code`, `errno`, `syscall`, `status` and `statusCode` of an error, when the value is short.
- `setUser` keeps the fields that the protocol does not have, for example `plan`. They go into `user.data`. Before, they were lost. The fields with personal data have their own rules: see "Choose what to report" in the README.

### Fixed

- An Express event has no transaction when one router has two mount paths that match the URL. Before, `use("/v1", sub).use("/:t", sub)` could give the wrong template.
- An event of more than 1 MiB first loses the data that the SDK adds by itself, and then `extra`. Before, it lost `extra` first.
- With `requestBody`, a card number, a token with a known form and a private key in a body become `[Filtered]`.
- A UUID, or a number that starts with `20`, for example a compact date, is never filtered as a card number.
- The SDK sends an event also when Node has no source of random numbers. Then the id of the event is weaker.
- `close()` works also after the app makes `Error` frozen.
- A log line of the SDK cannot start itself again, when the console of the app captures an event.

## [0.6.0] - 2026-12-24

### Added

- The transaction of a request in Express 4 and 5 is the method and the full route template, for example `GET /shops/:shop/orders/:id`. A name from `setTransaction` wins. If the SDK is not certain of the template, the event has no transaction. For example, Express 5 before 5.3 gives no name to a route in a router with a parameter in its path. For Fastify, the README has a hook.
- One log line when the server refuses an event, with the status and the code. The README has the fix for each code. Before, the event was lost with no line.
- The README tells to start Node with `--enable-source-maps`. An uploaded source map has no effect on a Node app.

### Changed

- A thrown value that is not an `Error` has a more useful text. For example, a `Response` gives its status and its URL with no query string. The titles of these issues change, so Mothtrap makes new issues for them.
- A `Map`, a `Set`, a `Headers`, a `FormData` or a `URLSearchParams` in extra, contexts or breadcrumb data keeps its entries, and the scrub filters its keys. A URL in a `Headers` has no query string. Before, it became `{}`.
- If `beforeSend` or `beforeBreadcrumb` returns a promise or something that is not an event or a breadcrumb, the SDK writes one line, and the value is lost. The SDK does not send the value of before the hook, because the hook can be the code that removes personal data. Before, the SDK sent an event with no data.
- `scrub` filters more keys: `pass`, `pin`, `otp` and the names that end with them as a word (`user_pass`, `cardPin`), and each name that contains `passphrase`, `signature`, `cvc`, `cc_number`, `cardnumber` or `encryption_key`. If the value of a normal key is now `[Filtered]`, for example `signature` or `pin`, give the key another name. It also filters the parameter `code` of a query.

### Fixed

- A frame `at async <url>` with no function name has the correct file and its source lines. Before, the file was `async file:///...`. The frames of these events change, so Mothtrap can make new issues for them.
- A pattern with the flag `g` in `ignoreErrors` matches each error. Before, it missed every second error.
- If `beforeBreadcrumb` throws, the SDK writes one line. Before, the breadcrumb was lost with no line.
- The text of an error, a symbol or a function name in extra counts in the limit of 256 KiB.
- If one field of an error or one value of extra throws when the SDK reads it, the SDK sends the other fields. Before, the event was lost or had less data.

## [0.5.0] - 2026-12-23

A Mothtrap server that is down, slow or behind a broken proxy does not affect the app. Each HTTP request has its own scope, with no code in the app.

### Added

- Each HTTP request has its own scope and its request data, in each framework on `node:http`, `node:https` and `node:http2`. It is automatic on Node 20.20, 22.22, 24 and later. The README has a table with the versions for HTTP/2. `requestHandler()` continues to work.
- On Node 18, 19, 21, 23, 20 before 20.20.0 and 22 before 22.22.0, the scope is not automatic. On these versions, an active `AsyncLocalStorage` can stop the app (CVE-2025-59466). Update Node, or use `requestHandler()` or `wrapRequestHandler()`. If the app does not, the SDK sends the errors with no data of the request, and writes one line. It also ignores `setTag`, `setTags` and `setContext` after the first connection of a client. Set the data of the process, for example a tag with the region, before the server listens.
- Bun before 1.5 needs the same wrappers, because it does not show the requests to the SDK.
- The README shows the hooks that send the errors of the routes of Fastify, Koa, Nest and Hono. These frameworks catch the errors, so the SDK does not see them without a hook. This is not new.
- The outage pause (PROTOCOL.md, section 7). When a send fails and no retry remains, the SDK drops the events and opens no connection for 60 seconds. Then one request is the probe. The option `outagePause` sets the length. One log line gives the host, the cause and the length.
- The option `maxQueueBytes` (default 10 MiB) limits the bytes of the events that wait to send.
- One log line tells about a rate limit, and one about a full queue. One log line at the end of the process, or at `close`, gives the count of all the lost events and the cause.
- The contract suite uses the `mothtrap-protocol` tag `protocol-v1.3.2` (`.protocol-ref`). The driver runs the scenarios `outage_*` with the capabilities `outage_pause` and `background_queue`.

### Changed

- In a process that listens for connections, the SDK ignores `setUser`, `addBreadcrumb`, `setExtra`, `setFingerprint` and `setTransaction` outside of a scope, and writes one line. Run the code of a timer, a queue job or a WebSocket message in `withScope`.
- `errorHandler()` sends the scope of the request that it gets. It does not use the scope of another request, for example in a callback of a connection pool.
- After the response, an event has the request with no body, and `body_omitted` is `not_read`. Thus an idle connection or a timer does not hold the body in memory.
- The first event after 5 seconds with no send goes out after 100 ms, not after 5 seconds. The events that follow wait for the batch as before.
- The SDK sends one request at a time. Before, each full batch opened one more connection to a slow server.
- An answer that is not from Mothtrap starts a pause with no retry: a `2xx` or `3xx` with no valid body, or a `401`, `403`, `404` or `405` with no Mothtrap error code. A `5xx` that is not in the retry list does the same. Before, a `404` page of a proxy turned the SDK off for the process.
- The SDK does not follow a redirect.
- `timeout` is 10 seconds at most. `Retry-After` is one hour at most when the answer has no Mothtrap error code.
- A small `maxQueueSize` sends the queue when it has this count. Before, the queue waited for the timer and dropped events.
- `flush` resolves `false` at once when the next retry comes after its time limit.
- A request does not keep the process alive. At the end of the process, the SDK sends the queue with no retry. It waits at most `shutdownTimeout` (2 seconds), or 0 seconds during a pause. Before, a server that did not answer held a script for 5 to 30 seconds.
- `shutdownTimeout` is 2000 at most (PROTOCOL.md, section 2). To wait longer, call `await Mothtrap.flush(timeoutMs)`.
- The SDK sends with `node:http` or `node:https`, not with the global `fetch`. Thus a mock of the global `fetch` and `setGlobalDispatcher` of `undici` have no effect on the SDK. On Node 24 and later, `NODE_USE_ENV_PROXY=1` still applies. To replace the sender, use the option `fetch`. With this option, a request can keep the process alive until `timeout`.
- A header value that is a URL or a path goes out with no query string, no fragment and no user info, for example `Referer` and `X-Original-URI`. Before, a token in the `Referer` went out.
- With `debug: true`, the line of a dropped event names the true cause: a pause or a rate limit with the seconds that remain, a full queue, a client that is off, or a filter of the app.
- With `--unhandled-rejections=warn-with-error-code`, the SDK sends a rejection only when the app has its own `unhandledRejection` listener. A listener of the SDK removes the warning and the exit code of Node. This applies to each `exitMode`. If the app has no listener at `init`, the SDK writes one line.
- A rejection with an object that is not an `Error` has the text of Node, for example `#<Object>`. If the app has its own `unhandledRejection` listener, the SDK sends the object itself, as before. The README shows this listener.

### Fixed

- The user, the tags and the breadcrumbs of one request do not go into the events of another request. Before, this occurred in an app with no `requestHandler` or `wrapRequestHandler`, for example with Fastify.
- A stop of the process by `SIGTERM` loses fewer errors. The first error after 5 seconds with no send goes out after 100 ms. The errors that follow in the next 5 seconds wait for the batch, and a signal can still lose them with no line. Call `close()` in the `SIGTERM` listener of the app, as the README shows.
- The URL of an HTTP/2 request has the host of `:authority`, not `localhost`.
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
- With `requestBody`, a text body or a JSON body that does not parse becomes `[Filtered]` when it contains a sensitive word. Before, it went out as it was.
- A proxy of `NODE_USE_ENV_PROXY` that opens no good tunnel does not hold the process or a socket.
- A closed client removes its listeners from the process when its last batch ends.
- A batch that the server refuses with `413` after the split writes one line. Before, the SDK dropped it in silence.
- A capture on a full stack does not stop the process. Before, it stopped Node 24 when the app used an `AsyncLocalStorage`.
- An uncaught error stays an unhandled event when a listener of the app captures the same error first.
- A secret at the end of a long source line does not go out in part. The SDK scrubs the line before it cuts the line.
- The SDK sends a stack overflow that the app captures in each frame. Before, a capture that failed with a full stack marked the error as sent, so the SDK dropped it.
- With `exitMode: "node"`, the process ends or lives as it does with no SDK. Before, an app with only an `uncaughtException` listener ended after a rejection.
- In a worker thread, the parent gets the `error` event of an uncaught error.
- A command line flag `--unhandled-rejections` wins over `NODE_OPTIONS`, also in the form with a space.
- With a DNS server that does not answer, the SDK does not call `dns.lookup`. Before, its lookups used the threads of Node, so a lookup of the app waited for up to 25 seconds.
- The scrubber of the source lines takes a linear time. It also hides a password after `://` when the URL has no valid scheme.
- `errorHandler()` always calls the next error middleware, also when `shouldHandle` throws.

## [0.4.1] - 2026-12-23

### Changed

- The first version that `release.yml` publishes to npm with trusted publishing (OIDC) and provenance. The code does not change.
- The README does not mention the SDKs of another error tracker. Mothtrap v0.9.0 and later accept only the Mothtrap SDKs.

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
