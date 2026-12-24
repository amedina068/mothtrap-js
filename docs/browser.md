# Browser details

This page is for `@mothtrap/browser`, `@mothtrap/vue` and `@mothtrap/react`. The [README](../browser#readme) has the setup and the options.

## When the SDK sends

The SDK sends after 20 events, 5 seconds after the first event, or when the page goes away. It sends one request at a time, with no preflight.

When the page goes away, the browser gives 64 KiB to all the last requests of the page, also those of your app. The SDK uses 30 KiB at most:

- It sends the newest events that fit. If they do not fit, it removes old frames and breadcrumbs.
- An event with more than about 29 KiB and no breadcrumbs is lost. A large `extra` or a large context is the usual cause.
- If the page stays open, for example after a change of the tab, the SDK sends the other events later.

An error that the page did not catch and that repeats inside one second makes one event. A second `captureException` of the same error object does nothing.

## Answers of the server

| Answer | What the SDK does |
|---|---|
| A network error, a timeout, `408`, `500`, `502`, `503`, `504` | Tries again 3 times at most, after a random wait of up to 1, 2 and 4 seconds. Then an outage pause starts. |
| Another `5xx`, for example `522` of a proxy | Starts an outage pause. |
| A `2xx` or `3xx` that is not from Mothtrap | Starts an outage pause. It does not follow a redirect. |
| `401`, `403`, `404`, `405` with no Mothtrap error code | Starts an outage pause. |
| `401`, `403`, `404`, `405` with a Mothtrap error code | Sends nothing more on this page. |
| `413` | Splits the batch in two halves one time. |
| `429` | Drops the new events until the end of `Retry-After`. |

A retry keeps the event ids, so the server stores each event one time. After a pause, the next event is one request with no retry. If it fails, a new pause starts. If the server sends a longer `Retry-After`, the longer time applies.

## Errors

- The SDK sends the causes of an error (`error.cause`), the members of an `AggregateError` and the two errors of a `SuppressedError`, 10 errors at most.
- A thrown value that is not an `Error` goes out as text. A `Response` gives its status and its URL.
- Without `sendErrorProperties`, only short values of `code`, `errno`, `syscall`, `status` and `statusCode` go out.
- With `sendErrorProperties`, these fields and the names with these words never go out: `request`, `response`, `header`, `body`, `config`, `content`, `doc`, `history` and `args`.

## Web workers

The SDK does not run in a worker. To send the errors of a worker, add this code to the page:

```js
worker.addEventListener("error", (event) => {
  const error = new Error(event.message);
  error.stack = `${event.message}\n    at ${event.filename}:${event.lineno}:${event.colno}`;
  Mothtrap.captureException(error);
  // Without this line, Chrome also gives the error to the page, and the SDK sends it again.
  event.preventDefault();
});
```

`preventDefault` also removes the line of the browser in the console.
