# @mothtrap/node

Mothtrap (formerly rustybar) is a self-hosted error tracker. This package is the Mothtrap SDK for Node.js. It sends errors, messages and breadcrumbs from a Node app to a self-hosted [Mothtrap](https://mothtrap.amedina.me) instance. It is on [npm](https://www.npmjs.com/package/@mothtrap/node).

## Support

| SDK | Protocol | Oldest server |
|---|---|---|
| 0.7.x | 1.3 | v0.4.0. The fields of linked errors need a server with protocol 1.3. |
| 0.6.x | 1.3 | v0.4.0. The fields of linked errors need a server with protocol 1.3. |
| 0.5.x | 1.3 | v0.4.0. The fields of linked errors need a server with protocol 1.3. |
| 0.4.x | 1.3 | v0.4.0. The fields of linked errors need a server with protocol 1.3. |

- Node 18 and later. The SDK uses `node:http` and `node:https` and has no dependencies.
- ES modules and CommonJS.
- Each framework on `node:http`, `node:https` or `node:http2`, for example Express, Fastify, Koa, Nest and Hono. The SDK needs no framework package.

## Install

```sh
npm install @mothtrap/node
```

## Quick start

1. Open the project in Mothtrap. Open the Keys page.
2. Copy the server key (`mts_...`).
3. Set the environment variables of the app:

   ```dotenv
   MOTHTRAP_URL=https://errors.example.com
   MOTHTRAP_KEY=mts_...
   MOTHTRAP_RELEASE=shop@2.4.0
   ```

4. Start the SDK before the other code of the app:

   ```js
   import * as Mothtrap from "@mothtrap/node";

   Mothtrap.init();
   ```

   With CommonJS, use `const Mothtrap = require("@mothtrap/node");`.

5. Send a test message:

   ```js
   Mothtrap.captureMessage("Mothtrap works", "info");
   ```

The SDK reads `MOTHTRAP_URL`, `MOTHTRAP_KEY`, `MOTHTRAP_ENVIRONMENT` and `MOTHTRAP_RELEASE`. The options of `init` have a higher priority than the variables.

CAUTION: The server key is a secret. Keep it in the environment of the server. Do not put it into a front-end bundle. A web page uses the browser key (`mtp_...`) with `@mothtrap/browser`.

## Requests

From 0.5.0, each HTTP request has its own scope. The table shows the versions of Node that need no code for this. The user, the tags and the breadcrumbs that one request sets do not go into the events of another request. The events of a request also have the request data.

```js
import Fastify from "fastify";
import * as Mothtrap from "@mothtrap/node";

Mothtrap.init();

const app = Fastify();
app.get("/orders/:id", async (request) => {
  Mothtrap.setUser({ id: request.user.id });
  return loadOrder(request.params.id);
});
await app.listen({ port: 3000 });
```

- The scope starts as a copy of the global scope. Set the data for all events, for example a tag with the region, before the server starts.
- `init` can run before or after the server starts.
- The scope stays with the async work that the request starts, for example a promise or a timer. Some code can lose the scope (see "Callbacks that run in the scope of another request").
- After the response, the scope keeps a small copy of the request with no body. An event that comes later has the URL and the headers, and `body_omitted` is `not_read`.
- The scope keeps the breadcrumbs, the extra and the contexts until the connection closes or gets a new request. So do not put large objects there.
- The SDK uses an `AsyncLocalStorage` of its own. It does not change a server, a function of Node or the `AsyncLocalStorage` of the app.

| Node | HTTP/1.1 and HTTPS | HTTP/2 |
|---|---|---|
| 18, 19, 20.0 to 20.19, 21, 22.0 to 22.21, 23 | Use a wrapper | Use a wrapper |
| 20, from 20.20 | Automatic | Use a wrapper |
| 22, from 22.22 | Automatic | Automatic |
| 24.0, 24.1 | Automatic | Use a wrapper |
| 24, from 24.2 | Automatic | Automatic |
| 25, 26 | Automatic | Automatic |
| Bun before 1.5 | Use a wrapper | Use a wrapper |
| Bun 1.5 | Automatic | Automatic |

### Versions of Node with no automatic scope

The versions in the first row have a fault (CVE-2025-59466). When an `AsyncLocalStorage` is active, a promise on a full stack stops the process, for example in an endless recursion. No `catch` can prevent it. So the SDK activates no `AsyncLocalStorage` on these versions. The same applies to Node 24 before 24.13 with the flag `--no-async-context-frame`.

On these versions, the SDK sends the same errors as on the other versions. But it ignores the user, the breadcrumbs and the other data that a request sets, because it cannot know the request. It writes one line to the console. There are two solutions:

- Update Node to 20.20.0, 22.22.0, 24.13.0 or later.
- Use a wrapper: `requestHandler()` for Express and Nest, or `wrapRequestHandler()` for each other framework.

```js
import { createServer } from "node:http";

// Fastify
const app = Fastify({
  serverFactory: (handler) => createServer(Mothtrap.wrapRequestHandler(handler)),
});

// Koa
createServer(Mothtrap.wrapRequestHandler(koa.callback())).listen(3000);
```

Bun before 1.5 does not have this fault, but it does not show the requests to the SDK. There, use a wrapper, or update Bun to 1.5.0. With no wrapper, the SDK ignores the user and the breadcrumbs also in a script, and `setTag` and `setContext` always change the global scope.

CAUTION: On these versions of Node, a wrapper or `withScope` activates an `AsyncLocalStorage`. Then an endless recursion can stop the process. Update Node when you can.

### Errors of the routes

Express gives the errors of the routes to `errorHandler()`. Fastify, Koa, Nest and Hono catch these errors, so the SDK does not see them. Add one of these hooks:

```js
// Fastify. Your own setErrorHandler() continues to work.
app.addHook("onError", async (request, reply, error) => {
  if (!(error.statusCode < 500)) Mothtrap.captureException(error);
});

// Koa. This listener replaces the console line of Koa.
app.on("error", (error) => {
  if (!error.expose) Mothtrap.captureException(error);
});

// Hono
app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  Mothtrap.captureException(error);
  return c.text("Internal Server Error", 500);
});

// Nest: app.useGlobalFilters(new ErrorFilter(app.get(HttpAdapterHost).httpAdapter))
@Catch()
class ErrorFilter extends BaseExceptionFilter {
  catch(error, host) {
    if (!(error instanceof HttpException) || error.getStatus() >= 500) {
      Mothtrap.captureException(error);
    }
    super.catch(error, host);
  }
}
```

### The transaction of a request

The transaction of an event is the method and the route template, for example `GET /orders/:id`. If your code calls `setTransaction`, that name wins.

| Framework | Transaction |
|---|---|
| Express 4 and 5 | Automatic, after Express finds the route. |
| Fastify and the other frameworks | Call `setTransaction` in a hook. |

```js
// Fastify 4 and 5
app.addHook("onRequest", async (request) => {
  const { url } = request.routeOptions;
  if (url) Mothtrap.setTransaction(`${request.method} ${url}`);
});
```

For Express, the name includes the path of each router above the route, for example `GET /shops/:shop/orders/:id`. If the SDK is not certain of the full template, the event has no transaction. Thus a name never has the value of a parameter. These are the usual cases:

- The path of the route is a regular expression or a list of paths, or the path of a router is a regular expression.
- The path of a router has a parameter, and the app uses Express 5 before 5.3. These versions do not keep the template of the router.
- In Express 4, the path of a router is a list, or it has text and a parameter in one part, for example `/shop-:id`.
- One router or one app has two mount paths, and the SDK cannot tell which one the request uses, for example `use("/v1", sub)` and `use("/:version", sub)`.
- The app of the route is in a router (`router.use(otherApp)`), or an error leaves the app of the route.

To give a name in these cases, call `setTransaction`.

### Callbacks that run in the scope of another request

This is a limit of `AsyncLocalStorage`. Some objects start in one request and then serve other requests. Their callbacks run in the scope of the first request:

- The callback API of a connection pool, for example `pool.query(sql, callback)` of `pg` or `mysql2`.
- The listeners of an `EventEmitter` that more than one request uses.
- A promise that more than one request uses, when a listener of the first request answers the others. An example is a cache or a loader that joins queries.
- The `clientError` listener of a server, on Node 20 from 20.20 and Node 22 from 22.22. It has the scope of the last request of the connection. Bind it when you make the server: `server.on("clientError", AsyncResource.bind(listener))`. Do not use `withScope` there, because it copies the scope of that request.

In such a callback, `setUser` changes the scope of the other request, and `captureException` sends the data of the other request. These are the solutions:

- Use the promise API: `await pool.query(sql)`. The code after `await` has the scope of its own request.
- Bind the callback: `pool.query(sql, AsyncResource.bind(callback))`, with `AsyncResource` of `node:async_hooks`.
- In Express, add `app.use(Mothtrap.requestHandler())` after the middleware that uses the callback. It gives the scope of the request back.

`errorHandler()` always uses the scope of the request that it gets.

### Code with no scope

In these cases, the code has no scope of its own:

- A request with a version of Node that has no automatic scope, and with no wrapper.
- A WebSocket or another connection after an HTTP upgrade. The `upgrade` listener and each message have no scope.
- A `data` listener of a request body on Node 24 and later. The `end` listener and `for await` have the scope.
- A cron job, a `setInterval` or a queue consumer.

In a process that listens for connections, the global scope goes into the events of all the requests. So the SDK does not put the data of one request there:

| Function, outside of a scope | In a server |
|---|---|
| `setUser`, `addBreadcrumb`, `setExtra`, `setFingerprint`, `setTransaction` | The SDK ignores the data and writes one line to the console. |
| `setTag`, `setTags`, `setContext` | They change the global scope. On the versions of Node with the CVE, the SDK ignores them after the first connection of a client. CAUTION: With HTTP/2 on Node 20 from 20.20, 24.0 and 24.1, the tag of one request goes into the events of the next requests, and the console has no line. Use `wrapRequestHandler` there. |

Run this code in `withScope` (see "Queue jobs, timers and WebSockets"). Set the tags and the contexts of the process, for example the region, before the server listens. Do not put personal data into a global tag or a global context.

## Express

To send the errors of the routes, add `errorHandler()` after the routes:

```js
import express from "express";
import * as Mothtrap from "@mothtrap/node";

Mothtrap.init();

const app = express();
// Only if the table in "Requests" tells you to use a wrapper:
// app.use(Mothtrap.requestHandler());
app.use(express.json());

app.get("/orders/:id", async (req, res) => {
  Mothtrap.setUser({ id: req.user.id });
  Mothtrap.addBreadcrumb({ category: "orders", message: "Load the order" });
  res.json(await loadOrder(req.params.id));
});

// After the routes, before your own error middleware.
app.use(Mothtrap.errorHandler());
app.use((error, req, res, next) => {
  res.status(500).send("Something failed.");
});

app.listen(3000);
```

- With an automatic scope, `requestHandler()` is not necessary. An app that has it continues to work, and the request gets no second scope.
- `errorHandler()` sends the error with the request data. Then it gives the error to the next error middleware.
- By default, `errorHandler()` sends an error with no HTTP status or with a status of 500 or more. It does not send an error with a 4xx status. To change this rule, give `shouldHandle`:

  ```js
  app.use(Mothtrap.errorHandler({ shouldHandle: (error) => error.status !== 404 }));
  ```

## node:http

Wrap the request listener with `wrapRequestHandler`:

```js
import { createServer } from "node:http";
import * as Mothtrap from "@mothtrap/node";

Mothtrap.init();

const server = createServer(
  Mothtrap.wrapRequestHandler(async (req, res) => {
    res.end(await render(req));
  }),
);
server.listen(3000);
```

If the listener throws an error, or returns a promise that rejects, the SDK sends the error with the request data. Then the wrapper throws the error again, so the behavior of the app does not change.

## Queue jobs, timers and WebSockets

The SDK does not know where a job starts. With no scope, the user and the breadcrumbs of one job go into the events of the next job. In a process that is also a server, the SDK ignores them. So run each job in its own scope with `withScope`:

```js
worker.process(async (job) =>
  Mothtrap.withScope(async () => {
    Mothtrap.setTransaction(job.name);
    Mothtrap.setContext("job", { name: job.name, id: job.id, attempts: job.attemptsMade });
    await handle(job);
  }),
);
```

The breadcrumbs, the user, the tags and the contexts that the job sets stay in its scope, also in its async work. They do not go into the events of another job.

Do the same for each run of a timer or a cron job, and for each message of a WebSocket:

```js
setInterval(() => {
  Mothtrap.withScope(async () => {
    Mothtrap.addBreadcrumb({ category: "cron", message: "Delete the old carts" });
    await deleteOldCarts().catch(Mothtrap.captureException);
  });
}, 60_000);

socket.on("message", (data) => {
  Mothtrap.withScope(() => {
    Mothtrap.setUser({ id: socket.userId });
    handleMessage(data);
  });
});
```

## The API

| Function | Effect |
|---|---|
| `init(options?)` | Starts the SDK and installs the process handlers. Returns the client, or `undefined` with `enabled: false`. A second call replaces the first client. |
| `captureException(error, context?)` | Sends an error. Returns the event id, or `undefined` when the SDK dropped it. |
| `captureMessage(text, level?, context?)` | Sends a message. The default level is `info`. |
| `addBreadcrumb(breadcrumb)` | Adds a breadcrumb: `{ type, category, message, level, data }`. |
| `setUser(user \| null)` | Sets the user: `{ id, email, username, name, data }`. Other fields go into `data`. |
| `setTag(key, value)`, `setTags(tags)` | Sets tags. A tag key has at most 64 characters, a value at most 200. |
| `setContext(name, object \| null)` | Sets a context, for example `setContext("order", { id: 7 })`. |
| `setExtra(key, value)` | Sets free-form data. |
| `setFingerprint(parts \| null)` | Sets the grouping override. `{{ default }}` means the default hash. |
| `setTransaction(name \| null)` | Sets the transaction, for example the route or the job name. |
| `withScope(callback)` | Runs the callback in a copy of the current scope. Returns the value of the callback. |
| `requestHandler()` | Express or Connect middleware. It gives a scope to a request that has none. |
| `errorHandler(options?)` | Express error middleware. Sends the error with the request data. The option is `shouldHandle(error)`. |
| `wrapRequestHandler(handler)` | Wraps a request listener of `node:http` or `node:http2`. It sends the errors of the listener, and gives a scope to a request that has none. |
| `flush(timeoutMs?)` | Sends the queue now. Resolves `true` when nothing waits to send. |
| `close(timeoutMs?)` | Sends the queue, then removes the process handlers. |
| `getClient()` | Returns the current client (`NodeClient`). |
| `isInApp(path)` | Tells if a frame path is in-app by the rule of the server. |
| `parseStack(stack)` | Parses a stack trace into frames, newest first. |

A call before `init`, or after `close`, does nothing. A server ignores some of these functions outside of a scope (see "Code with no scope").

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
| `url` | `MOTHTRAP_URL` | The base URL of the Mothtrap instance. It must start with `https://`. The SDK accepts `http://` only for an internal host (see "HTTPS and internal hosts"). A URL with a user name or a password is not valid. |
| `key` | `MOTHTRAP_KEY` | The server key of the project (`mts_...`). A key from before the rename starts with `rbs_` and stays valid. |
| `environment` | `MOTHTRAP_ENVIRONMENT`, else `NODE_ENV`, else `production` | The environment of the events. |
| `release` | `MOTHTRAP_RELEASE` | The release of the events, for example a git SHA or `shop@2.4.0`. |
| `dist` | none | The build of the release. |
| `serverName` | the host name | The `server_name` of the events. `false` sends no `server_name`. |
| `sampleRate` | `1` | The share of events to send, from 0 to 1. |
| `tags` | none | Tags for each event, for example `{ region: "mx" }`. A tag of the scope or of a capture wins. |
| `beforeSend` | none | `(event, hint) => event \| null`. Changes or drops each event. `hint.originalException` is the error. See "The hooks". |
| `beforeBreadcrumb` | none | `(breadcrumb) => breadcrumb \| null`. Changes or drops each breadcrumb. See "The hooks". |
| `maxBreadcrumbs` | `50` | The breadcrumbs that each scope keeps. The maximum is 100. |
| `breadcrumbs` | all on | `false` turns off all the automatic breadcrumbs. As an alternative, give `{ console, http }`. `console` is `true`, `false` or a list of methods. The default list is `["warn", "error"]`. They exist only inside a request or `withScope`. See "What the SDK sends". |
| `stackTraceLimit` | `20` | The most frames of a stack. If `Error.stackTraceLimit` is a smaller number, `init` sets it to this value. `false` changes nothing. With 50, a throw can take 2 to 4 times more time than with 10. |
| `sendUserEmail` | `false` | Sends `user.email`. |
| `sendUserName` | `false` | Sends `user.username` and `user.name`. |
| `sendUserIp` | `false` | Sends `user.ip_address`: the client address of the request (`req.ip` of Express, else the socket address), and the `X-Forwarded-For` header. |
| `requestBody` | `never` | `never`, `small` (10 KiB or less) or `always` (64 KiB or less). The SDK reads the parsed body (`req.body`, for example from `express.json()`). A file upload or a binary body is never sent. |
| `requestHeaders` | `[]` | More header names to send. See "Privacy defaults" for the default list. |
| `inAppInclude`, `inAppExclude` | `[]` | Path prefixes, absolute or relative to `projectRoot`. A frame that matches gets `in_app`. With no match, the frame has no `in_app`, and the server applies its rule. |
| `projectRoot` | `process.cwd()` | `file` of a frame is relative to this folder. |
| `contextLines` | `5` | The source lines before and after each frame line, from 0 to 5. The 10 newest in-app frames of each error have source lines. |
| `globalHandlers` | `true` | Installs the `uncaughtException` and `unhandledRejection` handlers. |
| `exitMode` | `node` | What the SDK does after an uncaught error. See "Uncaught errors and the exit". |
| `shutdownTimeout` | `2000` | The time limit of the last send before the process ends, in milliseconds. The maximum is 2000. To wait longer, call `await Mothtrap.flush(timeoutMs)` at the end of your code. |
| `compress` | `true` | Compresses a body larger than 1 KiB with gzip. |
| `outagePause` | `60000` | The length of the outage pause, in milliseconds. See "When Mothtrap is down". |
| `maxQueueSize` | `100` | The most events that wait to send, retries included. A queue with this count goes out at once. While the queue is full, the SDK drops each new event. |
| `maxQueueBytes` | `10485760` | The most bytes of the events that wait to send, retries included. |
| `timeout` | `5000` | The time limit of one request with its answer, in milliseconds. The maximum is 10000. |
| `fetch` | none | A function with the form of `fetch` that sends the requests. Without it, the SDK uses `node:http` or `node:https`. See "How the SDK sends" for its effect on the end of the process. |
| `scrub` | `true` | Replaces the values of sensitive keys (`password`, `token`, `secret`, `cookie`, `session`, `card_number`, `cvc`, `otp`, `pin` and more) with `[Filtered]`. See "Privacy defaults". |
| `enabled` | `MOTHTRAP_ENABLED`, else `true` | `false` turns off all sends, for tests. The variable can be `true`, `1`, `on`, `yes`, `false`, `0`, `off` or `no`. |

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
| `ignoreTransactions` | `[]` | Drops the events of a transaction. A string is the full name, and `*` in it matches each text. |
| `minLevel` | none | `debug`, `info`, `warning`, `error` or `fatal`. Drops each event with a lower level. |
| `sendErrorProperties` | `false` | Sends all the own fields of an error in the context `exception`. A field that can hold a request or an answer never goes out: `request`, `response`, `header`, `body`, `config`, `content`, `doc`, `history`, `args` and names with these words, for example `responseBody`. Without this option, only short values of `code`, `errno`, `syscall`, `status` and `statusCode` go out. |
| `scrubAllow` | `[]` | The exact names of keys that `scrub` does not filter, for example `max_tokens`. The name applies everywhere: in the extra data, the contexts, the breadcrumbs and the URLs. Upper case, `-` and `_` make no difference. A token with a known form or a card number in the value stays `[Filtered]`. |
| `debug` | `MOTHTRAP_DEBUG`, else `false` | Writes one line to the console for each capture, for each answer of the server, and for each event that does not go out, with the cause. The line has no key and no data of the event. |

Each list also takes a `RegExp`. The filters apply to automatic and manual captures. If a pattern is not valid, the SDK writes one line and ignores only this pattern.

```js
import * as Mothtrap from "@mothtrap/node";

Mothtrap.init({
  // Drop two known errors.
  ignoreErrors: ["AbortError", /^NotFoundError/],
  // Drop the events of the health routes.
  ignoreTransactions: ["GET /health*"],
  // Send only warnings and errors.
  minLevel: "warning",
  // See why an event does not go out.
  debug: true,
});

// Set data for one event only.
Mothtrap.captureException(new Error("The payment failed"), {
  level: "warning",
  tags: { step: "payment" },
  extra: { cart: { items: 3 } },
});
```

The transaction is the method and the route of the request (see "The transaction of a request"), or the name that `setTransaction` gives.

`setUser` can have other fields, for example `plan`. They go into `user.data`, also with these rules:

- An email address, a name of a person or an IP address needs its option: `sendUserEmail`, `sendUserName` or `sendUserIp`. Examples are `work_email`, `customerName` and `last_login_ip`. This applies at each depth, for example to `profile.name`. The `name` of a team, a plan, a company, an organization, a tenant, a role, a group, a project, a store or a shop goes out. The name of a thing goes out too, for example `product_name`.
- A phone number, an address, a birth date and a sensitive key become `[Filtered]`, also with `scrub: false`. To send one, put its name in `scrubAllow`.
- An object in `data` that you write yourself does not have these two rules.

## Source maps

If you build the app with TypeScript or a bundler, start Node with `--enable-source-maps`:

```sh
node --enable-source-maps dist/server.js
```

Then Node reads the map next to the built file, and the frames have the file, the line and the function of your source. Deploy the `.map` files with the app. If the source files are also on the server, the frames have the source lines.

Do not upload the maps of a Node app to Mothtrap. An uploaded map applies to the scripts of a web page only, so it has no effect here.

## Privacy defaults

The SDK sends little personal data by default:

- `user` has only `id`. The email, the names and the IP address need an option.
- `request.headers` has only these headers: `Accept`, `Accept-Language`, `Content-Type`, `Content-Length`, `Host`, `Origin`, `Referer`, `User-Agent` and `X-Request-Id`. `X-Forwarded-For` needs `sendUserIp`, or its name in `requestHeaders`.
- `Authorization`, `Cookie`, `Set-Cookie` and `Proxy-Authorization` are never sent unless you add them by name. With `scrub`, their values are still `[Filtered]`.
- No cookies. No request body (`body_omitted` is `policy`). The URL has no query string and no fragment.
- A header value that is a URL or a path has no query string, no fragment and no user info, for example `Referer`, `Location` and `X-Original-URI`.
- With `scrub`, a body that is only text becomes `[Filtered]` when it contains a sensitive word, for example `password`. This applies to `text/*` and to a JSON body that does not parse. In each other body, the card numbers and the tokens with a known form become `[Filtered]`. A body with a private key becomes `[Filtered]`.
- With `scrub`, these values become `[Filtered]`: the value of a sensitive key in the query, the body, extra, contexts, `user.data` and breadcrumb data, and a bearer token, a Mothtrap key, a JSON Web Token or a URL password in the source lines. The parameters `code` and `key` of a query are also `[Filtered]`, because they can be a login code and an API key.
- `scrub` also reads the text of an error, of a message and of a console breadcrumb. There, a token with a known form, a card number and the password of a URL become `[Filtered]`. The value after a sensitive key also becomes `[Filtered]`.
- `scrub` finds a key in JSON, also in JSON inside JSON, and in `password=x` and `{ password: 'x' }`. The values `none`, `null`, `true`, `false` and a placeholder (`?`, `$1`, `:name`, `%s`) stay.
- `password: x` with no quotes is often a usual sentence. So the key must end with a word such as `password`, `secret`, `token` or `api_key`. The value must have 6 or more characters, with a letter and a digit. A token must have 16 or more characters. For `Authorization`, `Cookie`, `Set-Cookie` and `X-Api-Key`, the text must have a digit or a word of 16 or more characters.
- A value with no quotes ends at the first space. It also ends at a comma, a semicolon, a closing bracket or a quote that has no text after it. The value of a parameter of a URL also ends at `&`, `;`, `#`, `<`, `>` or a quote. The value of the four headers ends at the end of the line.
- All other secrets in a text go out, for example `the password is x` or `password: Mark`. To remove them, use `beforeSend`.
- No environment variables, no local variables and no frame arguments.

The server also applies its PII rules to each event.

## What the SDK sends

- Errors that the app does not catch: `uncaughtException` (level `fatal`, `mechanism.type` `onuncaughtexception`) and `unhandledRejection` (level `error`, `mechanism.type` `onunhandledrejection`).
- The linked errors of an error, at most 10 in all (protocol 1.3). The SDK follows the cause of an error (`error.cause`) and the members of an `AggregateError` (`error.errors`). The list is depth first: the error, then each member of a group, then the cause. With more than one error, each one has `mechanism.exception_id`. Each linked error has `mechanism.type` `chained`, `parent_id` and `source` (`cause` or `errors[<index>]`). An `AggregateError` has `is_exception_group` true. A cause or a member that is not an `Error` becomes a synthetic error with its value as text. A server older than protocol 1.3 drops these fields and reads the list as a chain.
- The stack frames, newest first: the function, `abs_path`, `file` relative to `projectRoot`, the line and the column. A `file://` URL of an ES module becomes a path.
- The source lines around the line of a frame, read from disk. The SDK reads them only for an in-app frame: not for `node_modules`, not for the Node internals (`node:`). A file larger than 1 MiB gets no source lines. A line has at most 1,024 characters.
- `server_name` (the host name) and the contexts `runtime` (`node` and its version), `os` (the name and the kernel version) and `app` (the start time and the memory of the process).
- The request data in the scope of a request: the method, the URL, the query, the headers of the allow list and the body by the body policy.
- Breadcrumbs: console warnings and errors, and the outgoing requests of `node:http`, `node:https` and `fetch`. Each breadcrumb goes to the scope of the code that made the call: a request or `withScope`. A call with no scope makes no breadcrumb, also in a script, a worker thread or a cron job. Else the data of one job goes into the events of the next job. When the scope is full, the oldest automatic breadcrumb goes out first. The requests of the SDK make no breadcrumb.
- A request breadcrumb has the method, the URL, the status and the time until the headers of the answer. The URL has no user info, no query string and no fragment. With each value of `scrub`, a part of the path that looks like a key or an email address becomes `[Filtered]`.
- A console breadcrumb has the arguments as text, at most 1,024 characters. The SDK runs no getter and no `Proxy` of the app for it. A `Proxy` becomes `[Proxy]`. With `scrub`, the sensitive keys of an object become `[Filtered]`, and the rules for a text apply (see "Privacy defaults"). To remove another secret, use `beforeBreadcrumb`, or set `breadcrumbs: { console: false }`.
- Node 24 and later publish the console calls. On Node 18, 20 and 22, the SDK wraps `console.warn` and `console.error`, and `close` removes the wrapper.
- `trace.trace_id` and `trace.parent_span_id` from the W3C `traceparent` header of the request.

## How the SDK sends

- The SDK name in each batch is `mothtrap.javascript.node`, with the package `npm:@mothtrap/node`.
- One `POST` to `/api/ingest/v1/batch` with `Authorization: Bearer mts_...`, `Content-Type: application/json`, `Mothtrap-Protocol: 1.3` and `User-Agent: mothtrap.javascript.node/<version>`. The key is never in the URL.
- The first event after 5 seconds with no send goes out after 100 ms. The SDK collects the events that follow and sends them together: after 50 events, or 1 MiB of JSON, or 5 seconds.
- The timers and the requests of the SDK do not keep the process alive. When the event loop of Node is empty (`beforeExit`), the SDK sends the queue with no retry. This takes at most `shutdownTimeout`.
- After a network error, a timeout, or `408`, `500`, `502`, `503` or `504`, the SDK sends the same batch again, at most 3 times. The wait before each retry is random, up to 1, 2 and then 4 seconds. A retry keeps the event ids, so the server stores each event one time. If the last retry fails, an outage pause starts (see "When Mothtrap is down").
- The SDK sends one request at a time.
- After `429`, the SDK waits for `Retry-After` and drops new events until then. If the answer has no Mothtrap error code, the wait is one hour at most. `Mothtrap-Rate-Limits` can stop one item type for a time. The SDK also reads the old names `Rustybar-Rate-Limits` and `Rustybar-Protocol` of a server older than Mothtrap v0.5.0.
- After `413`, the SDK splits the batch in two halves one time.
- After `401`, `403`, `404` or `405` with a Mothtrap error code, the SDK drops the queue and sends nothing more in this process. It logs one error with the fix.
- The SDK never throws into the app. It logs its own errors one time to the console, with the prefix `[mothtrap]`.
- A proxy for `fetch` that the app sets with `setGlobalDispatcher` of `undici` has no effect on the SDK. On Node 24 and later, use `NODE_USE_ENV_PROXY=1`. As an alternative, use the option `fetch`.
- The SDK does not use the global `fetch`. A mock of the global `fetch` in a test has no effect on the SDK. Give the mock to the SDK with the option `fetch`.
- With the option `fetch`, a request can keep the process alive until the answer comes, or until `timeout`.
- `captureException` of the same error object two times sends it one time. Thus an error that `errorHandler` sent and that the app logs with `captureException` gives one event.

## When Mothtrap is down

A Mothtrap server that is down, slow or behind a broken proxy does not affect the app. The SDK sends in the background, and no function of the SDK waits for the server, except `flush` and `close`.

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
- The process ends, or the app closes the client, and events were not sent. The line gives the count and the cause. The count has each lost event one time, also the events that a pause, a rate limit or a full queue dropped.

The option `outagePause` changes the length of the pause. If the server sends a longer `Retry-After`, the longer time applies.

These limits also protect the app:

- One request takes at most 5 seconds (`timeout`), with the answer. The SDK accepts 10 seconds at most. If the time ends before the end of the answer, the send failed.
- The SDK reads at most 64 KiB of an answer.
- The queue has a limit by count (`maxQueueSize`) and by bytes (`maxQueueBytes`).
- A request does not keep the process alive. At the end of the process, the SDK waits at most 2 seconds (`shutdownTimeout`). During a pause, it does not wait.
- The DNS lookup and the connection take at most 1.5 seconds. If the DNS server does not answer, the SDK does not call `dns.lookup`, so it does not block the lookups of the app. With a proxy, the 1.5 seconds include the tunnel.

## Uncaught errors and the exit

A listener for `uncaughtException` or `unhandledRejection` changes the behavior of Node: Node does not exit any more. Thus the SDK does what Node does with no listener. The option `exitMode` sets this behavior:

| `exitMode` | After an uncaught exception | After an unhandled rejection |
|---|---|---|
| `node` (default) | The SDK sends the error, prints it to stderr, sends the queue (at most `shutdownTimeout`) and exits with code 1. If the app has its own `uncaughtException` listener, the process does not exit. | The same. If the app has its own `unhandledRejection` or `uncaughtException` listener, the process does not exit. The SDK obeys the `--unhandled-rejections` flag of Node. See below for `warn-with-error-code`. |
| `always` | The SDK sends the error and exits with code 1, also when the app has its own listener. | The same, but not with `warn-with-error-code` and no listener of the app. |
| `never` | The SDK sends the error. The process does not exit. | The same, but not with `warn-with-error-code` and no listener of the app. |

With `node`, the process ends or lives as it does with no SDK, for each value of `--unhandled-rejections`. In a worker thread, the parent gets the `error` event.

With `--unhandled-rejections=warn-with-error-code`, a listener removes the warning and the exit code of Node. Thus the SDK sends a rejection in this mode only when the app has its own `unhandledRejection` listener. This applies to each `exitMode`. If the app has no such listener when `init` runs, the SDK writes one line.

A rejection can have a reason that is not an `Error`, for example `Promise.reject({ code: 42 })`. Then Node raises its own error, and its text shows an object only as `#<Object>`. The SDK sends this text. To get the full object, reject with an `Error`, or add an `unhandledRejection` listener to the app:

```js
process.on("unhandledRejection", (reason) => {
  console.error(reason);
});
```

With this listener, the SDK sends the object, with its sensitive keys filtered. The listener also stops the exit of Node after a rejection. This solution does not apply to `--unhandled-rejections=strict`, because Node raises its error before the listener.

After an uncaught exception, the state of the process is not known. Use `never` only when another part of the app stops the process.

A signal, for example the `SIGTERM` of a deploy, stops the process at once, and the events of the last 5 seconds can be lost. The SDK does not listen for signals, because a listener stops the default exit of Node. To send the queue, use the listener of your app:

```js
process.on("SIGTERM", async () => {
  server.close();
  await Mothtrap.close(2000);
  process.exit(0);
});
```

The SDK cannot send the queue after `process.exit()`. Before you call `process.exit()`, call `await Mothtrap.flush()`.

## HTTPS and internal hosts

The SDK sends the key in each request. Thus the URL must start with `https://`. The SDK accepts `http://` only for an internal host:

| Host | Example |
|---|---|
| `localhost` | `http://localhost:8000` |
| A name with no dot, for example a Docker Compose service name | `http://mothtrap:8000` |
| A name that ends in `.localhost`, `.test`, `.internal` or `.local` | `http://mothtrap.internal`, `http://host.docker.internal` |
| A loopback or private IPv4 address: `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` | `http://172.18.0.5:8000` |
| The IPv6 loopback `::1`, or a unique local IPv6 address (`fc00::/7`) | `http://[fd00::5]:8000` |

A link-local address (`169.254.0.0/16`, `fe80::/10`) is not internal, because cloud metadata services use it. The SDK reads the host from the URL text only. It does no DNS lookup.

## Troubleshooting

The SDK logs one line for each problem, with the prefix `[mothtrap]`. Set `debug: true` to see each capture and each answer of the server.

| Code or message | Cause | Fix |
|---|---|---|
| "The SDK has no URL or no key" | `MOTHTRAP_URL` or `MOTHTRAP_KEY` is not set. | Set both variables, or the `url` and `key` options. |
| "The URL must start with https://" | The URL uses `http://` for a host that is not internal. | Use `https://`, or an internal host name (see "HTTPS and internal hosts"). |
| "The URL has user info" | The URL has a user name or a password. | Remove them from the URL. |
| "The key has a bad character" | The variable has more than the key, for example a line break at its end. | Copy the key again. |
| `missing_key`, `malformed_key` | The key is empty or has the wrong form. | Copy the server key (`mts_` and 32 hex characters) from the Keys page. |
| `invalid_key` | The key is not known, or it was rotated. | Copy the current server key from the Keys page. |
| `key_disabled` | The key is disabled. | Turn on the key on the Keys page, or use another key. |
| `server_key_in_browser` | The request had an `Origin` header. | A Node app does not send `Origin`. Look for a proxy that adds it. |
| `unknown_version` | The server is older than v0.4.0. | Upgrade Mothtrap. |
| "The SDK drops the events and sends nothing for 60 seconds" | Mothtrap is down, a proxy answers in its place, or the URL is wrong. | Read the cause in the line. Make sure that `MOTHTRAP_URL` is the base URL of Mothtrap. |
| `item_too_large` | The event has more than 1 MiB of JSON. | Put less data in `extra` and in the contexts. |
| `invalid_item` | The event breaks a rule of the protocol. | Look at the changes that `beforeSend` makes in the event. |
| `rate_limited` | The key is over its limit. | The SDK waits and sends again. Raise the limit of the key on the Keys page, or use `sampleRate`. |
| "The SDK read RUSTYBAR_URL" | The app uses an old variable name. | Rename the variable to `MOTHTRAP_URL`. The old names work until Mothtrap v1.0.0. |
| "The SDK ignored the data of a request or a job" | Code of a server called `setUser`, `addBreadcrumb` or a similar function outside of a scope. | Run the code in `withScope` (see "Code with no scope"). |
| "The SDK ignored data, or sent an event with no request" | The SDK gives no automatic scope with this version of Node or Bun. | For a request, update Node or Bun, or use a wrapper (see "Requests"). For a job, a timer or a WebSocket message, use `withScope`. |
| An event has few frames | The app set a small `Error.stackTraceLimit`, or 20 frames are not sufficient. | Set the option `stackTraceLimit` to a larger number. |
| The frames show the built file, not the TypeScript source | Node does not read the source maps. | Start Node with `--enable-source-maps` (see "Source maps"). |
| A frame has no source lines | It is not one of the 10 newest in-app frames, it is in `node_modules`, the file is larger than 1 MiB, or the file is not on the disk (for example a bundle with no copy of the source). | Deploy the source files, or use `inAppInclude`. |
| Events are lost at the end of a script | The script calls `process.exit()`. | Call `await Mothtrap.flush()` before `process.exit()`. |

## License

MIT
