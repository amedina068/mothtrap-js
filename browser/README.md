# @mothtrap/browser

The browser SDK of [Mothtrap](https://mothtrap.amedina.me), a self-hosted error tracker. It sends the errors, the messages and the breadcrumbs of a web page to your Mothtrap server.

[npm](https://www.npmjs.com/package/@mothtrap/browser) · [Mothtrap server](https://github.com/amedina068/mothtrap) · [Website](https://mothtrap.amedina.me) · [CLI](https://github.com/amedina068/mothtrap-cli) · [Protocol](https://github.com/amedina068/mothtrap-protocol) · Other SDKs: [Vue](https://github.com/amedina068/mothtrap-js/tree/main/vue), [React](https://github.com/amedina068/mothtrap-js/tree/main/react), [Node.js](https://github.com/amedina068/mothtrap-js/tree/main/node), [PHP](https://github.com/amedina068/mothtrap-php), [Laravel](https://github.com/amedina068/mothtrap-laravel), [Python](https://github.com/amedina068/mothtrap-python), [Rust](https://github.com/amedina068/mothtrap-rust), [Go](https://github.com/amedina068/mothtrap-go)

For a Vue or React app, install `@mothtrap/vue` or `@mothtrap/react`. They use this package.

## Install

```sh
npm install @mothtrap/browser
```

## Quick start

1. In Mothtrap, open the **Keys** page of the project and copy the browser key (`mtp_...`).
2. Call `init` one time, before the other code of the page:

   ```js
   import * as Mothtrap from "@mothtrap/browser";

   Mothtrap.init({
     url: "https://errors.example.com",
     key: "mtp_...",
     environment: "production",
     release: "shop@2.4.0",
   });
   ```

The SDK now sends each error that the page does not catch.

CAUTION: Never put the server key (`mts_...`) in the front end. A server key is a secret. If a page had a server key, rotate the key.

### With a script tag

```html
<script
  src="https://unpkg.com/@mothtrap/browser@0.9.2/dist/mothtrap.iife.js"
  integrity="sha384-H69Pz32vOatbQ6FW5v0renDz/XPdymjnEtknAZoKV6c5q4VDSh3Wcdplgk6pggvW"
  crossorigin="anonymous"
></script>
<script>
  Mothtrap.init({ url: "https://errors.example.com", key: "mtp_..." });
</script>
```

The [GitHub release](https://github.com/amedina068/mothtrap-js/releases) of each version has its `integrity` hash. Always give the exact version and the hash, because a script from a CDN runs with the rights of your page. It is safer to serve `dist/mothtrap.iife.js` from your own site.

## Make sure that it works

Add this line after `init`, then load the page:

```js
Mothtrap.captureException(new Error("Mothtrap works"));
```

The error is in the issues of the project after some seconds. If it is not there, read the lines with `[mothtrap]` in the browser console. A new key works after about 10 seconds.

## Identify the user

Call `setUser` when you know the user, and again after a sign-in or a sign-out:

```js
Mothtrap.setUser({ id: user.id, username: user.username });

// After the sign-out:
Mothtrap.setUser(null);
```

Your code decides. Each field that you give goes out: `id`, `email`, `username`, `name`, `ip_address` and your own fields, for example `plan` or `phone`. Your own fields go into `user.data`. No option is necessary.

- Passwords, tokens and other credentials become `[Filtered]`, also in nested fields. The SDK finds them by the name of the field.
- If you give an object of a class, only its `id` goes out. Give a plain object with the fields that you choose.
- `setUser(null)` removes the user. The event keeps the IP address of the request.

CAUTION: Do not give a full row of a database. Usually, a row in the browser is a plain object, and then each column goes out. The SDK cannot know that a column with the name `pw_digest` is a secret. Select the fields:

```js
// Not safe: each column of the row goes out.
Mothtrap.setUser(row);

// Safe: only these two fields go out.
Mothtrap.setUser({ id: row.id, username: row.username });
```

The SDK itself finds no user. An `ip_address` that you give wins over the address that the server adds.

## Protect the browser key

The browser key is public. Each visitor can copy it and send fake errors with it. To limit this:

- On the **Keys** page, click **Edit** on the key and add the allowed origins of your site. This needs Mothtrap v0.6.0 or later.
- Set a low rate limit on the key.
- If someone abuses the key, rotate it.

The server also limits each client address, to 100 events a minute by default (`MOTHTRAP_BROWSER_RATE_LIMIT`).

## Send events

```js
try {
  await checkout();
} catch (error) {
  // The second argument applies to this event only.
  Mothtrap.captureException(error, { level: "warning", tags: { step: "payment" } });
}

// Mothtrap groups the events of one template in one issue.
Mothtrap.captureMessage("Order {order} failed", "error", { params: { order: 42 } });
```

| Function | Effect |
|---|---|
| `init(options)` | Starts the SDK and returns the client. A second call replaces the first client. |
| `captureException(error, context?)` | Sends an error. Returns the event id, or `undefined` when the SDK dropped it. |
| `captureMessage(text, level?, context?)` | Sends a message. The default level is `info`. |
| `addBreadcrumb(breadcrumb)` | Adds a breadcrumb: `{ type, category, message, level, data }`. |
| `setUser(user \| null)` | Sets the user, or removes it. See [Identify the user](#identify-the-user). |
| `setTag(key, value)`, `setTags(tags)` | Sets tags. A key has 64 characters at most, a value 200. |
| `setContext(name, object \| null)` | Sets a context, for example `setContext("order", { id: 7 })`. |
| `setExtra(key, value)` | Sets other data. |
| `setFingerprint(parts \| null)` | Changes the group of the events. `{{ default }}` is the default group. |
| `setTransaction(name \| null)` | Sets the transaction, for example the name of the route. |
| `flush(timeoutMs?)` | Sends the queue now. Resolves `true` when nothing waits. |
| `close(timeoutMs?)` | Sends the queue, then stops the SDK. |
| `getClient()` | Returns the current client. |

`context` can have `level`, `tags`, `extra`, `contexts`, `fingerprint`, `mechanism` and `params`.

## Options

| Option | Default | Effect |
|---|---|---|
| `url` | required | The base URL of the Mothtrap server. |
| `key` | required | The browser key of the project. |
| `enabled` | `true` | `false` turns off all sends, for example in tests. |
| `environment` | none | The environment of the events, for example `production`. |
| `release` | none | The release of the events, for example a git SHA. |
| `dist` | none | The build of the release. |
| `tags` | none | Tags for all events, for example `{ region: "mx" }`. |
| `debug` | `false` | Logs the cause for each event that does not go out. |
| `minLevel` | none | The lowest level that goes out: `debug`, `info`, `warning`, `error`, `critical` or `fatal`. |
| `ignoreErrors` | `[]` | Drops an error when `"Type: message"` contains the text, or a message when it contains the text. |
| `ignoreTransactions` | `[]` | Drops the events of these transactions. `*` matches each text. |
| `allowUrls` | `[]` | Sends only the errors whose newest frame has a URL with one of these texts. |
| `denyUrls` | `[]` | Drops the errors whose newest frame has a URL with one of these texts. |
| `defaultIgnores` | `true` | Drops `ResizeObserver loop` messages, `Script error.` with no file, and the errors of browser extensions. |
| `sampleRate` | `1` | The share of the events that go out, from 0 to 1. |
| `beforeSend` | none | `(event, hint) => event \| null`. Changes or drops each event. `hint.originalException` is the error. |
| `beforeBreadcrumb` | none | `(breadcrumb) => breadcrumb \| null`. Changes or drops each breadcrumb. |
| `breadcrumbs` | all on | `false`, or `{ console, fetch, xhr, navigation, clicks, urlQuery }`. See [Breadcrumbs](#breadcrumbs). |
| `maxBreadcrumbs` | `50` | The breadcrumbs that an event keeps. The maximum is 100. |
| `sendUserIp` | `true` | Asks the server to add the IP address of the visitor to the user. `false` sends no address. |
| `sendUserEmail`, `sendUserName` | `false` | No effect in a browser. They are for a user that the SDK finds by itself, as in Node. |
| `sendErrorProperties` | `false` | Sends all the own fields of an error, but no request, answer, header, body or config. |
| `scrub` | `true` | Replaces the values of sensitive keys, such as `password` and `token`, with `[Filtered]`. |
| `scrubAllow` | `[]` | Exact key names that `scrub` keeps, for example `max_tokens`. |
| `globalHandlers` | `true` | Sends the errors and the rejections that the page does not catch. |
| `stackTraceLimit` | `50` | The most frames of a stack. `false` does not change `Error.stackTraceLimit`. |
| `maxEventsPerPage` | `100` | The most events that the page sends in one hour. |
| `maxQueueSize` | `100` | The most events that wait. A full queue drops the new events. |
| `maxQueueBytes` | `2097152` | The most bytes of the events that wait. |
| `timeout` | `10000` | The time limit of one request, in milliseconds. The maximum is 10000. |
| `outagePause` | `60000` | The length of the outage pause, in milliseconds. |
| `compress` | `false` | Compresses the body with gzip. The browser then sends a preflight. |
| `fetch` | the global `fetch` | The function that sends the requests. |
| `sdk` | this package | The SDK name and version. Only for packages that use this SDK. |

`beforeSend` and `beforeBreadcrumb` cannot be `async`. If a hook throws, returns a promise or returns another value, the SDK drops the data and logs one line. To drop data with no line, return `null`. If `beforeSend` changes the `abs_path` of a frame, the event has no debug id for that file.

## Choose what to report

```js
Mothtrap.init({
  url: "https://errors.example.com",
  key: "mtp_...",
  ignoreErrors: ["AbortError", /^TypeError: Load failed/],
  ignoreTransactions: ["/preview/*"],
  minLevel: "warning",
});

// Your code gives the name of the transaction. Call this again when the page changes.
Mothtrap.setTransaction(location.pathname);
```

Each list takes texts and `RegExp` values. The Vue router option and the Inertia helpers of `@mothtrap/vue` and `@mothtrap/react` set the transaction for you.

If an event is missing, set `debug: true` and read the cause in the console. If your code is a browser extension, set `defaultIgnores: false`.

## Privacy

By default, the SDK sends the page URL and the referrer with no query string, and the `User-Agent`. It sends no user until your code calls `setUser`.

- The server adds the IP address of the visitor. To turn it off, set `sendUserIp: false`.
- Each field that you give to `setUser` goes out, except the credentials. If a field must not go out, do not give it.
- `scrub` reads the names of the keys. It does not read text. So `console.error("Bearer abc")` sends the token in a breadcrumb. To prevent this, use `beforeBreadcrumb` or set `breadcrumbs: { console: false }`.
- `scrubAllow` applies everywhere. Never give it the name of a credential.

### Breadcrumbs

| Key | Default | Breadcrumb |
|---|---|---|
| `console` | `["warn", "error"]` | The console methods in the list. `true` is all of them. |
| `fetch`, `xhr` | `true` | The method, the URL and the status of each request. |
| `navigation` | `true` | Each change of the page URL. |
| `clicks` | `true` | A short CSS selector. Never the text of an element or the value of an input. |
| `urlQuery` | `false` | `true` keeps the query string in the URLs of the requests. |

The browser tools can show the SDK as the source of a `console.warn` or `console.error` line. Add the SDK file to the ignore list of the tools, or set `console: false`.

## Source maps

To see your source in the stack trace of a minified bundle, upload its source maps.

With Vite and Mothtrap v0.12.0 or later, use the plugin [`@mothtrap/vite`](https://github.com/amedina068/mothtrap-js/tree/main/vite#readme). Each build uploads its maps, and you need no release:

```js
// vite.config.js
import mothtrap from "@mothtrap/vite";

export default { plugins: [mothtrap()] };
```

### With the CLI

For another build tool, or for Mothtrap v0.6.0 or later, upload the maps of each release with the Mothtrap CLI.

1. In Mothtrap, open **Account**, then **API tokens**. Make a token with the ability `releases:write`, and put it in `MOTHTRAP_TOKEN`.
2. Give one release name to the build and to `init`. With Vite:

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

3. Build, then upload the maps with the [Mothtrap CLI](https://github.com/amedina068/mothtrap-cli#install) before the deploy. Replace `1` with the id of the project:

   ```sh
   export RELEASE="$(git rev-parse HEAD)"
   export MOTHTRAP_URL=https://errors.example.com
   npx vite build
   mothtrap sourcemaps upload dist/assets --release "$RELEASE" --url-prefix '~/assets/' --project 1 --delete-after
   ```

`--delete-after` deletes the maps, so the deploy does not make your source public. The URL prefix is the path of the scripts on your site. For Laravel with Vite, use the folder `public/build/assets` and the prefix `~/build/assets/`.

[Source maps](https://github.com/amedina068/mothtrap-js/blob/main/docs/source-maps.md) has the steps for Next.js, and for an upload with no CLI.

## Content Security Policy

| Directive | Source |
|---|---|
| `connect-src` | The URL of your Mothtrap server, for example `https://errors.example.com`. |
| `script-src` | The origin of the script, only if you load the SDK from a CDN. |

The SDK does not need `'unsafe-eval'`.

## Servers and workers

On a server (SSR), `init` does nothing, so you can import the package there. In a web worker or a service worker, the SDK sends nothing. [Browser details](https://github.com/amedina068/mothtrap-js/blob/main/docs/browser.md#web-workers) has the code that sends the errors of a worker.

With zone.js (Angular), the timers of the SDK run in the zone. After an error, the zone has a pending timer for 5 seconds.

## When Mothtrap is down

The SDK sends in the background, so the page does not wait. It tries a failed batch again, 3 times at most. Then it drops the events and sends nothing for 60 seconds (`outagePause`). The events of this pause are lost, and the console has one line.

[Browser details](https://github.com/amedina068/mothtrap-js/blob/main/docs/browser.md) has the action for each answer of the server, and the limits when the page closes.

## Troubleshooting

| Console line or code | Fix |
|---|---|
| "The SDK sends nothing, because it has no URL or no key" | Set `url` and `key`. Make sure that the build has the environment variables. |
| `missing_key`, `malformed_key` | Copy the browser key from the Keys page: `mtp_` and 32 hex characters. |
| `invalid_key` | The key is wrong or rotated. Copy the current browser key from the Keys page. |
| `key_disabled` | Enable the key on the Keys page, or use another key. |
| `server_key_in_browser` | Use the browser key. Rotate the server key, because it is now public. |
| `origin_not_allowed` | Add the origin of the console line to the key on the Keys page. |
| `unknown_version` | Update the server. It is older than v0.4.0. |
| `item_too_large` | Put less data in `extra` and in the contexts. An event has 1 MiB at most. |
| `invalid_item` | Look at the changes that `beforeSend` makes in the event. |
| `rate_limited` | Raise the limit of the key on the Keys page, or use `sampleRate`. |
| A CORS error, with `compress: true` | Remove `compress`. Then the console shows the code of the server. |

After a refused key or origin, the SDK sends nothing more on this page. Correct the cause and load the page again.

## Support

| SDK | Protocol | Oldest Mothtrap server |
|---|---|---|
| 0.9 | 1.4 | v0.4.0. The allowed origins of a key need v0.6.0, and the debug ids need v0.12.0. |
| 0.4 to 0.8 | 1.3 | v0.4.0. The allowed origins of a key need v0.6.0. |
| 0.3 | 1.1 | v0.4.0. The allowed origins of a key need v0.6.0. |
| 0.2 | 1.1 | v0.4.0 |

The SDK works in Chrome, Edge, Firefox and Safari of the last 5 years. The bundle is about 12.7 KiB with gzip.

[Changelog](https://github.com/amedina068/mothtrap-js/blob/main/browser/CHANGELOG.md)

## License

MIT
