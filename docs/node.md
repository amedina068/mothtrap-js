# Node details

This page is for `@mothtrap/node`. The [README](../node#readme) has the setup and the options.

## Answers of the server

The SDK sends after 50 events, 1 MiB of JSON or 5 seconds. It sends one request at a time.

| Answer | What the SDK does |
|---|---|
| A network error, a timeout, `408`, `500`, `502`, `503`, `504` | Tries again 3 times at most, after a random wait of up to 1, 2 and 4 seconds. Then an outage pause starts. |
| Another `5xx`, for example `522` of a proxy | Starts an outage pause. |
| A `2xx` or `3xx` that is not from Mothtrap | Starts an outage pause. It does not follow a redirect. |
| `401`, `403`, `404`, `405` with no Mothtrap error code | Starts an outage pause. |
| `401`, `403`, `404`, `405` with a Mothtrap error code | Sends nothing more in this process, and logs the fix. |
| `413` | Splits the batch in two halves one time. |
| `429` | Drops the new events until the end of `Retry-After`. |

A retry keeps the event ids, so the server stores each event one time. After a pause, the next event is one request with no retry. If it fails, a new pause starts. If the server sends a longer `Retry-After`, the longer time applies.

If the process ends and events were not sent, the SDK logs one line with their number and the cause.

The SDK does not use the global `fetch`, so a mock of `fetch` or a dispatcher of `undici` has no effect on it. Use the option `fetch` in place of them. With this option, a request can keep the process alive until `timeout`.

## Uncaught errors

| `exitMode` | After an uncaught exception | After an unhandled rejection |
|---|---|---|
| `node` | The SDK sends the error, prints it and exits with code 1. If the app has its own `uncaughtException` listener, the process does not exit. | The same. The process does not exit if the app has its own `unhandledRejection` or `uncaughtException` listener. The SDK obeys the flag `--unhandled-rejections`. |
| `always` | The SDK sends the error and exits with code 1. | The same. |
| `never` | The SDK sends the error. The process does not exit. | The same. |

CAUTION: After an uncaught exception, the state of the process is not known. Use `never` only when another part of the app stops the process.

- With `--unhandled-rejections=warn-with-error-code`, the SDK sends a rejection only when the app has its own `unhandledRejection` listener.
- If the reason of a rejection is not an `Error`, Node hides the object, and the event has only `#<Object>`. Reject with an `Error`.
- In a worker thread, the parent gets the `error` event.

## Event data

- The SDK sends the causes of an error (`error.cause`), the members of an `AggregateError` and the two errors of a `SuppressedError`, 10 errors at most.
- The 10 newest in-app frames have source lines. Files in `node_modules` and files of more than 1 MiB have none.
- The SDK opens only JavaScript, TypeScript, Vue and Svelte files. It opens no network path, and no file in a folder with a name that starts with a point, for example `.git`. The usual folders of a build stay open, for example `.next` and `.output`.
- If the app changes the message of an error after the throw, this error can lose its source lines. To add a text, use `new Error(text, { cause: error })`.
- If the app makes a message shorter, or copies a stack from another place, a text can still make a frame. The SDK then opens only a source file.
- An event has the host name, the version of Node, the operating system, and the start time and the memory of the process.
- The trace ids come from the header `traceparent` of the request.
- Automatic breadcrumbs exist only inside a request or `withScope`. A breadcrumb of an outgoing request has the method, the URL with no query string, the status and the time.
- Without `sendErrorProperties`, only short values of `code`, `errno`, `syscall`, `status` and `statusCode` go out.
- With `sendErrorProperties`, these fields and the names with these words never go out: `request`, `response`, `header`, `body`, `config`, `content`, `doc`, `history` and `args`.

## Scrub rules

`scrub` filters credentials before they leave your app. It has the default rules of the Mothtrap server. The rules apply to each error, message, tag, context, breadcrumb and request, to `extra` and to the data of the user.

**The names of the keys.** The value of a sensitive key becomes `[Filtered]`, for example `password`, `token`, `secret`, `cookie`, `card_number`, `cvc`, `otp` and `pin`. This also applies to a key in a text: `password=x`, `{ password: 'x' }`, `--api-key x`, `<password>x</password>` and JSON.

- The keys `code` and `key` are sensitive in a query, a form and a body. In other data, `code` is often the cause of an error, so it stays.
- A name that only contains such a word stays, for example `password_policy` and `token_type`. But if the value of `token_type` is a random text, it becomes `[Filtered]`.
- In `password: x`, the value must have 6 or more characters with a letter and a digit. A token must have 16 or more characters.

**The values.** These values become `[Filtered]` with each key:

- Card numbers, private keys, JSON Web Tokens, the hashes of passwords and tokens with a known form.
- The password of a URL, for example in `https://user:password@host`. With no `https:`, a host must follow the `@`, for example in `admin:PASSWORD@proxy:8080`. The text `queue:emails@redis` stays.
- The secret part of a webhook URL: Slack, Discord, Telegram, Zapier, Make, Microsoft Teams and Google Chat.
- A secret in a percent-encoded text.

**The URL of a request.** A part of the path with 32 or more characters and a digit becomes `[Filtered]`, but a UUID stays. The route also tells which part is a secret, for example in `/reset/:token`.

**A body that is a text.** In JSON, a form and XML, only the secret becomes `[Filtered]`. If another text has a word such as `password`, for example in CSV, the full body becomes `[Filtered]`.

**An object with a sensitive name.** The full object becomes `[Filtered]`, for example `credentials`. An object with the name `auth`, `session` or `session_store` keeps its structure, and only its secret fields become `[Filtered]`.

**The limit.** The rules read about 200,000 characters of one event, for all its texts together. So a large event does not stop your app. After the limit, a value becomes `[Truncated]`. The SDK reads `extra` last. The URL and the headers of the request have a limit of their own, and the body has another one.

In the user, the digits of `id` and `username` are never a card number. A phone number also stays. With `scrub: false`, the SDK still filters the credentials of the user, but the object `data` of the user goes out as it is.

Two places have other rules:

- In the source lines, a bearer token, a Mothtrap key, a JSON Web Token and the password of a URL become `[Filtered]`.
- In the URL of an outgoing request, a part of the path that looks like a key or an email address becomes `[Filtered]`.

These values go out:

- A secret in usual text, for example `the password is x` or `password: Mark`.
- A token in a URL with no scheme, for example `TOKEN@host`, because it has the form of an email address.
- The `name` of a team, a plan, a company or a product.
- An email address in a text. To hide it, use the switch of the project on the server.

`Authorization`, `Cookie`, `Set-Cookie` and `Proxy-Authorization` go out only if you add them to `requestHeaders`. With `scrub`, their values are still `[Filtered]`. A header that is a URL, for example `Referer`, has no query string.

`scrubAllow` does not count upper case, `-` and `_`. The rules for the values still apply to an allowed key.
