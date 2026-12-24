# @mothtrap/browser

Mothtrap (formerly rustybar) is a self-hosted error tracker. This package is the Mothtrap SDK for browsers. It sends errors, messages and breadcrumbs from a web page to a self-hosted [Mothtrap](https://mothtrap.amedina.me) instance. It is on [npm](https://www.npmjs.com/package/@mothtrap/browser).

For a Vue 3 app, use [`@mothtrap/vue`](https://github.com/amedina068/mothtrap-js/tree/main/vue). It uses this package.

## Support

| SDK | Protocol | Oldest server |
|---|---|---|
| 0.7.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |
| 0.6.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |
| 0.5.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |
| 0.4.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |
| 0.3.0 | 1.1 | v0.4.0. The allowed origins of a browser key need v0.6.0. |
| 0.2.0 | 1.1 | v0.4.0 |

The SDK works in the browsers that have `fetch` and `Promise`: Chrome, Edge, Firefox and Safari of the last 5 years. The default entry is about 12.5 KiB with gzip.

## Install

```sh
npm install @mothtrap/browser
```

Or load the IIFE build with a `<script>` tag. It defines the global `Mothtrap`:

```html
<script
  src="https://unpkg.com/@mothtrap/browser@0.7.0/dist/mothtrap.iife.js"
  integrity="sha384-HASH"
  crossorigin="anonymous"
></script>
```

A script from a CDN runs with the rights of your page. Pin the exact version, and add the `integrity` attribute (Subresource Integrity). Then the browser refuses a file that changed. Replace `HASH` with the hash of `dist/mothtrap.iife.js` of the version that you pin. This README gives no hash, because the hash is known only after the release build.

The GitHub release of each version gives the hash. To get the hash yourself, get the file from npm and hash it:

```sh
npm pack @mothtrap/browser@0.7.0
tar -xzf mothtrap-browser-0.7.0.tgz package/dist/mothtrap.iife.js
openssl dgst -sha384 -binary package/dist/mothtrap.iife.js | openssl base64 -A
```

It is better to serve the file from your own origin. Copy `dist/mothtrap.iife.js` of the package into your public folder, or import the package in your bundle.

## Quick start

1. Open the project in Mothtrap. Open the Keys page.
2. Copy the browser key (`mtp_...`). The browser key is public. It goes into the JavaScript bundle.
3. Call `init` one time, before the other code of the app:

```js
import * as Mothtrap from "@mothtrap/browser";

Mothtrap.init({
  url: "https://errors.example.com",
  key: "mtp_...",
  environment: "production",
  release: "shop@2.4.0",
});
```

Then the SDK sends each error that the page does not catch. To send an error that the app catches:

```js
try {
  await checkout();
} catch (error) {
  Mothtrap.captureException(error);
}
```

The browser key is public by design. Each visitor of your page can read it. Thus someone can use the key to send fake errors, create fake issues and fill the rate limit of the key. To limit this abuse:

- Keep the rate limit of the key low. To set it, click Edit on the key on the Keys page.
- If someone abuses the key, rotate it.

The server v0.4.0 and later also limits each client address that sends with a browser key. The default is 100 events each minute for each address. An IPv6 address counts with its /64 network. The administrator of the server changes this limit with `MOTHTRAP_BROWSER_RATE_LIMIT`. Before Mothtrap v0.5.0, the name was `RUSTYBAR_BROWSER_RATE_LIMIT`.

Mothtrap v0.6 and later can limit a browser key to a list of allowed origins. To set the list, click Edit on the key on the Keys page. If the origin of the page is not in the list, the server answers `403 origin_not_allowed`. Then the SDK sends nothing more on this page and logs one error with the origin of the page. Mothtrap v0.5 has no such list and accepts a browser key from each origin.

A server older than Mothtrap v0.5.0 gives keys with the old prefixes: `rbp_` for a browser key and `rbs_` for a server key. These keys keep working. The SDK accepts a browser key with `mtp_` or `rbp_`.

CAUTION: Never put the server key (`mts_...`) in the front end. A server key is a secret. If the key starts with `mts_` or `rbs_`, the SDK sends nothing and logs one error. Rotate a server key that was in a front-end bundle.

## The API

| Function | Effect |
|---|---|
| `init(options)` | Starts the SDK. Returns the client, or `undefined` on a server (SSR), in a worker, with no `url` or `key`, or with `enabled: false`. A second call replaces the first client. |
| `captureException(error, context?)` | Sends an error. Returns the event id, or `undefined` when the SDK dropped it. |
| `captureMessage(text, level?, context?)` | Sends a message. The default level is `info`. |
| `addBreadcrumb(breadcrumb)` | Adds a breadcrumb: `{ type, category, message, level, data }`. |
| `setUser(user \| null)` | Sets the user: `{ id, email, username, name, data }`. Other fields go into `data`. |
| `setTag(key, value)`, `setTags(tags)` | Sets tags. A tag key has at most 64 characters, a value at most 200. |
| `setContext(name, object \| null)` | Sets a context, for example `setContext("order", { id: 7 })`. |
| `setExtra(key, value)` | Sets free-form data. |
| `setFingerprint(parts \| null)` | Sets the grouping override. `{{ default }}` means the default hash. |
| `setTransaction(name \| null)` | Sets the transaction, for example the route name. |
| `flush(timeoutMs?)` | Sends the queue now. Resolves `true` when nothing waits to send. |
| `close(timeoutMs?)` | Sends the queue, then removes the handlers and the breadcrumb wrappers. If other code wrapped the same function later, its wrapper stays. |
| `getClient()` | Returns the current client. |

`context` of a capture can have `level`, `tags`, `extra`, `contexts`, `fingerprint` and `mechanism`. For `captureMessage`, it can also have `params`, the values of the `{placeholders}`:

```js
Mothtrap.captureMessage("Order {order} failed", "error", { params: { order: 42 } });
// message.formatted: "Order 42 failed"
// message.template:  "Order {order} failed"
```

## Options

"Choose what to report" has the options that drop events and that add data.

| Option | Default | Effect |
|---|---|---|
| `url` | (required) | The base URL of the Mothtrap instance. |
| `key` | (required) | The browser key of the project (`mtp_...`, or `rbp_...` from an older server). |
| `environment` | none | For example `production`. |
| `release` | none | For example a git SHA or `shop@2.4.0`. |
| `dist` | none | The build of the release. |
| `sampleRate` | `1` | The share of events to send, from 0 to 1. |
| `tags` | none | Tags for each event, for example `{ region: "mx" }`. A tag of the scope or of a capture wins. |
| `beforeSend` | none | `(event, hint) => event \| null`. Changes or drops each event. `hint.originalException` is the error. See "The hooks". |
| `beforeBreadcrumb` | none | `(breadcrumb) => breadcrumb \| null`. Changes or drops each breadcrumb. See "The hooks". |
| `maxBreadcrumbs` | `50` | The maximum is 100. |
| `stackTraceLimit` | `50` | The most frames of a stack. If `Error.stackTraceLimit` is a smaller number, `init` sets it to this value. `false` changes nothing. |
| `maxEventsPerPage` | `100` | The most events that the page sends in one hour. The hour starts with its first event. After this count, the SDK writes one line and drops the new events until the hour ends. |
| `sendUserEmail` | `false` | Sends `user.email`. |
| `sendUserName` | `false` | Sends `user.username` and `user.name`. |
| `sendUserIp` | `false` | Asks the server to fill `user.ip_address` from the address of the request (`infer_ip`). |
| `compress` | `false` | Compresses the body with gzip. The header `Content-Encoding` makes the browser send a preflight. |
| `enabled` | `true` | `false` turns off all sends, for tests. |
| `timeout` | `10000` | The time limit of one request with its answer, in milliseconds. The maximum is 10000. |
| `outagePause` | `60000` | The length of the outage pause, in milliseconds. See "When Mothtrap is down". |
| `maxQueueSize` | `100` | The most events that wait to send, retries included. A queue with this count goes out at once. While the queue is full, the SDK drops each new event. |
| `maxQueueBytes` | `2097152` | The most bytes of the events that wait to send, retries included. |
| `globalHandlers` | `true` | Installs the `error` and `unhandledrejection` handlers. |
| `breadcrumbs` | all on | `false` turns off all the automatic breadcrumbs. As an alternative, give `{ console, fetch, xhr, navigation, clicks, urlQuery }`. `console` is `true`, `false` or a list of methods. The default list is `["warn", "error"]`. `urlQuery` is `false` by default. See "What the SDK sends". |
| `scrub` | `true` | Replaces the values of sensitive keys (`password`, `token`, `secret`, `cookie`, `session`, `card_number`, `cvc`, `otp`, `pin` and more) with `[Filtered]` in extra, contexts, breadcrumb data, the object arguments of console breadcrumbs and a thrown value that is not an `Error`. The SDK does not scrub strings. |

### The hooks

`beforeSend` and `beforeBreadcrumb` must return the value at once. They cannot be `async`.

A hook can be the code that removes personal data. So the SDK never sends the value of before the hook. In these cases, the SDK writes one line, and the event or the breadcrumb is lost:

- The hook returns a promise. The SDK cannot wait for it.
- The hook throws.
- The hook returns something that is not an event or a breadcrumb, for example `true`.

To drop an event or a breadcrumb with no line, return `null`.

## Choose what to report

| Option | Default | Effect |
|---|---|---|
| `ignoreErrors` | `[]` | Drops an error when `"Type: message"` contains the string, and a message when its text contains the string. |
| `ignoreTransactions` | `[]` | Drops the events of a transaction. A string is the full name, and `*` in it matches each text. The browser SDK sets no transaction by itself: see the example. |
| `minLevel` | none | `debug`, `info`, `warning`, `error` or `fatal`. Drops each event with a lower level. |
| `defaultIgnores` | `true` | Drops the usual noise: `ResizeObserver loop` messages, `Script error.` with no file, and errors with all their URLs in a browser extension. An error of your code that goes through an extension goes out. |
| `allowUrls` | `[]` | When the list is not empty, the SDK sends only the errors with a URL that contains a string of the list. The URL is the one of the newest frame that has a URL. |
| `denyUrls` | `[]` | Drops the errors with a URL that contains a string of the list. It is the same URL as for `allowUrls`. |
| `sendErrorProperties` | `false` | Sends all the own fields of an error in the context `exception`. A field that can hold a request or an answer never goes out: `request`, `response`, `header`, `body`, `config`, `content`, `doc`, `history`, `args` and names with these words, for example `responseBody`. Without this option, only short values of `code`, `errno`, `syscall`, `status` and `statusCode` go out. |
| `scrubAllow` | `[]` | The exact names of keys that `scrub` does not filter, for example `max_tokens`. The name applies everywhere: in the extra data, the contexts, the breadcrumbs and the URLs. Upper case, `-` and `_` make no difference. The server still filters a token or a card number in the value. |
| `debug` | `false` | Writes one line to the console for each event that does not go out, with the cause. It also writes a line when `enabled` is `false`. The lines have no key and no data of the event. |

Each list also takes a `RegExp`. The filters apply to automatic and manual captures. If a pattern is not valid, the SDK writes one line and ignores only this pattern.

```js
import * as Mothtrap from "@mothtrap/browser";

Mothtrap.init({
  url: "https://errors.example.com",
  key: "mtp_0123456789abcdef0123456789abcdef",
  // Drop two known errors.
  ignoreErrors: ["AbortError", /^TypeError: Load failed/],
  // Drop the events of the preview pages.
  ignoreTransactions: ["/preview/*"],
  // Send only warnings and errors.
  minLevel: "warning",
  // See why an event does not go out.
  debug: true,
});

// Your code gives the name of the transaction. Call this again when the page changes.
Mothtrap.setTransaction(location.pathname);

// Set data for one event only.
Mothtrap.captureException(new Error("The payment failed"), {
  level: "warning",
  tags: { step: "payment" },
  extra: { cart: { items: 3 } },
});
```

The router option of `@mothtrap/vue` and the Inertia helpers of `@mothtrap/vue` and `@mothtrap/react` set the transaction for you.

`setUser` can have other fields, for example `plan`. They go into `user.data`, also with these rules:

- An email address, a name of a person or an IP address needs its option: `sendUserEmail`, `sendUserName` or `sendUserIp`. Examples are `work_email`, `first_name` and `last_login_ip`. This applies at each depth, also to `profile.name` and `team.name`.
- A phone number, an address, a birth date and a sensitive key become `[Filtered]`, also with `scrub: false`. To send one, put its name in `scrubAllow`.
- An object in `data` that you write yourself does not have these two rules.

If your code runs in a browser extension, set `defaultIgnores: false`. An error of a lazy script that does not load after a deploy goes out.

## Source maps

Without a source map, the frames of a minified bundle have short names and one long line. With the map, Mothtrap shows the file, the line and the code of your source. The upload needs Mothtrap v0.6.0 or later. The server applies a map to the events that come after its upload.

For Next.js, use the steps of [`@mothtrap/react`](https://github.com/amedina068/mothtrap-js/tree/main/react#source-maps-of-nextjs).

1. In Mothtrap, open **Account**, then **API tokens**. Make a token with the ability `releases:write`. Mothtrap v0.6 does not have this page. There, run `mothtrap token:create --name=ci --abilities=releases:write --user=<your email>` on the server. Keep it in a secret of your CI, with the name `MOTHTRAP_TOKEN`.
2. Set the name of the release. The upload and `init` must use the same text:

   ```sh
   export RELEASE="$(git rev-parse HEAD)"
   ```

3. Give the release to the bundle, and build with source maps. With Vite, `hidden` writes the maps and puts no link to them in the bundle:

   ```js
   // vite.config.js
   export default {
     build: { sourcemap: "hidden" },
     define: { __RELEASE__: JSON.stringify(process.env.RELEASE) },
   };
   ```

   ```js
   Mothtrap.init({ url: "https://errors.example.com", key: "mtp_...", release: __RELEASE__ });
   ```

4. After the build and before the deploy, upload the maps. Use the [CLI of Mothtrap](https://github.com/amedina068/mothtrap-cli#install). Replace `1` with the id of the project. `--delete-after` deletes the maps after the upload, so that the deploy does not make your source public:

   ```sh
   export MOTHTRAP_URL=https://errors.example.com
   mothtrap sourcemaps upload dist/assets --release "$RELEASE" --url-prefix '~/assets/' --project 1 --delete-after
   ```

The URL prefix is the path of the scripts on your site. `~` matches each host. For a Laravel app with Vite, the folder is `public/build/assets` and the prefix is `~/build/assets/`.

If you cannot install the CLI, use `curl` for step 4. The prefix of each map includes its subfolder:

```sh
cd dist/assets
find . -name '*.js.map' | sed 's|^\./||' | while read -r map; do
  curl -sS --fail-with-body -X POST "$MOTHTRAP_URL/api/v1/projects/1/source-maps" \
    -H "Authorization: Bearer $MOTHTRAP_TOKEN" \
    -F "release=$RELEASE" \
    -F "url_prefix=~/assets/${map%"${map##*/}"}" \
    -F "files[]=@\"$map\"" || exit 1
done && find . -name '*.map' -delete
```

## What the SDK sends

- Errors that the page does not catch (`error` and `unhandledrejection`). The handlers of the app still run.
- The linked errors of an error, at most 10 in all (protocol 1.3). The SDK follows the cause of an error (`error.cause`) and the members of an `AggregateError` (`error.errors`). The list is depth first: the error, then each member of a group, then the cause. With more than one error, each one has `mechanism.exception_id`. Each linked error has `mechanism.type` `chained`, `parent_id` and `source` (`cause` or `errors[<index>]`). An `AggregateError` has `is_exception_group` true. A cause or a member that is not an `Error` becomes a synthetic error with its value as text. A server older than protocol 1.3 drops these fields and reads the list as a chain.
- The stack frames, newest first, from the V8, SpiderMonkey and JavaScriptCore stack formats. `file` and `abs_path` are the script URL with no query string and no fragment, so `?v=` and `?t=` of the Vite dev server do not change them. The server removes the content hash of a bundle name, so `app-3f9c2a1b.js` and `app-9d8e7f6a.js` give the same issue.
- The SDK wraps `fetch`, `console`, `XMLHttpRequest` and `history`. It removes the frames of these wrappers from each event. Thus the newest frame of a failed `fetch` is the code of your app, and `allowUrls` and `denyUrls` look at the URL of this frame.
- A thrown value or a rejection that is not an `Error`, as text. An `Event` gives its type and the URL of its target. If the event holds an error (`event.error` or `event.reason`), this error is a linked error. A `Response` or an `XMLHttpRequest` gives its status and its URL. These URLs have no query string. A string that the page throws has one frame, with the file and the line that the browser gives.
- Breadcrumbs: console warnings and errors, `fetch` and `XMLHttpRequest` (method, URL, status), navigation (`pushState`, `replaceState`, `popstate`) and clicks (a short CSS selector, never the text of an element or the value of an input).
- A console breadcrumb has the arguments as text. The text has at most 1,024 characters. The SDK scrubs the sensitive keys of an object. It does not run the getters of an object. The SDK does not scrub strings, because the build has a size limit. Thus `console.error("Bearer abc")` sends `Bearer abc`, and `console.error(JSON.stringify({ password }))` sends the password. To remove such text, use `beforeBreadcrumb`, or set `breadcrumbs: { console: false }`.
- The SDK wraps `console.warn` and `console.error`. Thus the developer tools can show the file of the SDK as the source of a line. To see the source of your app, add the SDK file to the ignore list of the developer tools. As an alternative, set `breadcrumbs: { console: false }`.
- The page URL and the `Referer` with no query string and no fragment, and the `User-Agent`.
- The URL of a `fetch` or `XMLHttpRequest` breadcrumb is the origin and the path. The SDK removes the query string, the fragment and the user info, because they can hold tokens and signed URLs. With `breadcrumbs: { urlQuery: true }`, the SDK keeps the query string. Then `scrub` replaces the values of sensitive parameters, for example `token` and `code`, with `[Filtered]`.
- The user id. The email, the names and the IP address only with the options above.

## How the SDK sends

- The SDK name in each batch is `mothtrap.javascript.browser`, with the package `npm:@mothtrap/browser`. `@mothtrap/vue` sends its own name.
- One `POST` to `/api/ingest/v1/batch?key=mtp_...&protocol=1.3` with `Content-Type: text/plain;charset=UTF-8` and `credentials: "omit"`. This is a "simple" request, so the browser sends no preflight. The protocol version is in the query, not in a `Mothtrap-Protocol` header, because a custom header makes a preflight. A server older than Mothtrap v0.5.0 does not allow that header in its preflight answer.
- The SDK collects events and sends them together: after 20 events, or 5 seconds after the first event, or when the page goes away.
- When the page goes away (`pagehide`, or `visibilitychange` to hidden), the SDK sends with `keepalive`. The browser limits all the keepalive bodies of the page to 64 KiB, also those of the app. Thus the SDK sends the newest events that fit in 30 KiB. If the events do not fit, each one keeps its 10 newest frames and loses the data that the SDK adds by itself. An event that is still too large goes out with only its newest breadcrumbs. The other events stay in the queue, and the SDK sends them if the page stays open. If the browser refuses the keepalive request, the SDK sends the body with `navigator.sendBeacon`.
- An event that has more than about 29 KiB with no breadcrumbs cannot go out when the page goes away. If the page closes before the usual batch sends this event, the event is lost. A large `extra` or a large context is the usual cause.
- The page can stay open, for example after a change of the tab. If this send failed, the events go back to the queue. Then the SDK sends them in the usual way, with the same ids. This send never starts an outage pause.
- After a network error, a timeout, or `408`, `500`, `502`, `503` or `504`, the SDK sends the same batch again, at most 3 times. The wait before each retry is random, up to 1, 2 and then 4 seconds. A retry keeps the event ids, so the server stores each event one time. If the last retry fails, an outage pause starts (see "When Mothtrap is down").
- The SDK sends one request at a time.
- After `429`, the SDK waits for `Retry-After` and drops new events until then. If the answer has no Mothtrap error code, the wait is one hour at most. `Mothtrap-Rate-Limits` can stop one item type for a time. A server older than Mothtrap v0.5.0 sends this header with the old name `Rustybar-Rate-Limits`. The SDK reads both names.
- After `413`, the SDK splits the batch in two halves one time.
- The SDK never throws into the app. It logs its own errors one time to the console, with the prefix `[mothtrap]`.
- An error that the page did not catch and that repeats inside one second counts as one event. `captureException` of the same error object two times sends it one time.

## When Mothtrap is down

A Mothtrap server that is down, slow or behind a broken proxy does not affect the page. The SDK sends in the background, and no function of the SDK waits for the server, except `flush` and `close`.

When a send fails and no retry remains, an outage pause of 60 seconds starts:

1. The SDK drops the events that wait to send. It never sends them later.
2. During the pause, the SDK drops each new event and opens no connection.
3. After the pause, the next event is a probe: one request with no retry. If the probe fails, a new pause starts. If the server accepts the probe, the SDK works as before.

| Answer | What the SDK does |
|---|---|
| A network error, a timeout, `408`, `500`, `502`, `503`, `504` | At most 3 retries, then a pause. |
| Another `5xx`, for example `522` of a proxy | A pause, with no retry. |
| A `2xx` or a `3xx` that is not from Mothtrap, for example an HTML page or a redirect | A pause, with no retry. The SDK does not follow a redirect. |
| `401`, `403`, `404` or `405` with no Mothtrap error code | A pause, with no retry. |

The SDK writes one line to the console when a pause starts, for example:

```text
[mothtrap] errors.example.com: the server answered 503. The SDK drops the events and sends nothing for 60 seconds.
```

The SDK also writes one line in these cases, not one line for each event:

- A rate limit starts. The line gives the status and the length of the wait.
- The queue is full.
- The server refuses an event, for example because it is too large. The line gives the status and the code.
- The page sent `maxEventsPerPage` events in one hour.

The option `outagePause` changes the length of the pause. If the server sends a longer `Retry-After`, the longer time applies.

These limits also protect the page:

- One request takes at most 10 seconds (`timeout`), with the answer. The SDK accepts 10 seconds at most. If the time ends before the end of the answer, the send failed.
- The SDK reads at most 64 KiB of an answer.
- The queue has a limit by count (`maxQueueSize`) and by bytes (`maxQueueBytes`).
- The browser gives 64 KiB to all the `keepalive` requests and beacons of the page. The SDK uses at most 30 KiB when the page goes away, for at most 3 seconds.

## Content Security Policy

If your page has a Content Security Policy, add these sources:

| Directive | Source | Why |
|---|---|---|
| `script-src` | The origin of the script, for example `https://unpkg.com`. | Only for the IIFE build from a CDN. A bundled or self-hosted SDK needs no new source. |
| `connect-src` | The URL of your Mothtrap instance, for example `https://errors.example.com`. | The SDK sends with `fetch` and `navigator.sendBeacon`. |

The SDK does not use `eval` or `new Function`. Thus it does not need `'unsafe-eval'`.

## Server-side rendering

The import does not touch `window` or `document`. On the server, `init` does nothing and returns `undefined`. The other functions do nothing.

## Workers

The SDK does not run in a web worker or a service worker. There, `init` writes one line, sends nothing and returns `undefined`. An error that a web worker does not catch goes to the `error` event of the `Worker` object. Chrome then also gives the error to the page, so the SDK sends it with no code of yours. To send it one time in each browser, use this code. The event has no error object, so the code makes an error with the place of the event:

```js
worker.addEventListener("error", (event) => {
  const error = new Error(event.message);
  error.stack = `${event.message}\n    at ${event.filename}:${event.lineno}:${event.colno}`;
  Mothtrap.captureException(error);
  // Without this line, the browser also gives the error to the page, and the SDK sends it again.
  event.preventDefault();
});
```

Without the place, the errors of all your workers go into one issue. `preventDefault` also stops the line of the browser in the console.

## Troubleshooting

If the console shows "The SDK sends nothing, because it has no URL or no key", set the options `url` and `key`. An environment variable that the build does not have is the usual cause.

The SDK logs the error code of a refusal to the console. Each code has its fix:

| Code | Cause | Fix |
|---|---|---|
| `missing_key`, `malformed_key` | The key is empty or has the wrong form. | Copy the browser key (`mtp_` and 32 hex characters) from the Keys page. |
| `invalid_key` | The key is not known, or it was rotated. | Copy the current browser key from the Keys page. |
| `key_disabled` | The key is disabled. | Turn on the key on the Keys page, or use another key. |
| `server_key_in_browser` | The page uses the server key (`mts_` or `rbs_`). | Use the browser key. Rotate the server key, because it is now public. |
| `origin_not_allowed` | Mothtrap v0.6 and later only. The origin of the page is not in the list of allowed origins of the key. | Add the origin to the key on the Keys page. The console error gives the origin. |
| `unknown_version` | The server is older than v0.4.0. | Upgrade the server. |
| `item_too_large` | The event has more than 1 MiB of JSON. | Put less data in `extra` and in the contexts. |
| `invalid_item` | The event breaks a rule of the protocol. | Look at the changes that `beforeSend` makes in the event. |
| `rate_limited` | The project, the key or the client address is over its rate limit. | The SDK waits and sends again. Raise the limit of the key on the Keys page, or use `sampleRate`. |

After a refusal of the key, the origin or the version (`401`, `403`, `404` or `405`), the SDK drops the events that wait to send. Then it sends nothing more on this page. After `item_too_large` or `invalid_item`, only that event is lost.

The option `compress` makes the browser send a preflight. If the key has a list of allowed origins and the origin of the page is not in it, the server refuses the preflight. Then the browser shows a CORS error, and the SDK sees a network error, not `origin_not_allowed`. The SDK sends the batch again at most 3 times, then an outage pause starts. To see the code, remove `compress`.

## License

MIT
