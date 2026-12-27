# @mothtrap/node

The Node.js SDK of [Mothtrap](https://mothtrap.amedina.me), a self-hosted error tracker. It sends the errors, the messages and the breadcrumbs of a Node app to your Mothtrap server.

[npm](https://www.npmjs.com/package/@mothtrap/node) · [Mothtrap server](https://github.com/amedina068/mothtrap) · [Website](https://mothtrap.amedina.me) · [CLI](https://github.com/amedina068/mothtrap-cli) · [Protocol](https://github.com/amedina068/mothtrap-protocol) · Other SDKs: [Browser](https://github.com/amedina068/mothtrap-js/tree/main/browser), [Vue](https://github.com/amedina068/mothtrap-js/tree/main/vue), [React](https://github.com/amedina068/mothtrap-js/tree/main/react), [PHP](https://github.com/amedina068/mothtrap-php), [Laravel](https://github.com/amedina068/mothtrap-laravel), [Python](https://github.com/amedina068/mothtrap-python)

## Install

```sh
npm install @mothtrap/node
```

## Quick start

1. In Mothtrap, open the **Keys** page of the project and copy the server key (`mts_...`). Mothtrap shows a server key one time. If you do not have the key, click **Rotate** to get a new one. The old key then stops.
2. Put the URL and the key in the environment of the app, for example in `.env`:

   ```dotenv
   MOTHTRAP_URL=https://errors.example.com
   MOTHTRAP_KEY=mts_...
   ```

3. Start the SDK before the other code of the app:

   ```js
   import * as Mothtrap from "@mothtrap/node";

   Mothtrap.init();
   ```

   With CommonJS, use `const Mothtrap = require("@mothtrap/node");`.

The SDK does not load a `.env` file. Start Node with `node --env-file=.env app.js`, or use the tool of your framework.

The SDK now sends uncaught exceptions and unhandled rejections. The process then ends, as it does with no SDK.

CAUTION: The server key is a secret. Keep it out of git and out of the front end.

## Make sure that it works

Put this code in `mothtrap-test.mjs`. Then run `node --env-file=.env mothtrap-test.mjs`:

```js
import * as Mothtrap from "@mothtrap/node";

Mothtrap.init({ debug: true });
Mothtrap.captureMessage("Mothtrap works");
await Mothtrap.flush();
```

The console shows `the server answered 202`, and the message is in the issues of the project after some seconds. For another answer, read [Troubleshooting](#troubleshooting). A new key works after about 10 seconds.

## Identify the user

Call `setUser` in each request, after your authentication:

```js
// Express
app.use((req, res, next) => {
  if (req.user) Mothtrap.setUser({ id: req.user.id, username: req.user.username });
  next();
});

// Fastify
app.addHook("preHandler", async (request) => {
  const { user } = request;
  if (user) Mothtrap.setUser({ id: user.id, username: user.username });
});

// Koa
app.use(async (ctx, next) => {
  const { user } = ctx.state;
  if (user) Mothtrap.setUser({ id: user.id, username: user.username });
  await next();
});

// Hono
app.use(async (c, next) => {
  const user = c.get("user");
  if (user) Mothtrap.setUser({ id: user.id, username: user.username });
  await next();
});
```

Your code decides. Each field that you give goes out: `id`, `email`, `username`, `name`, `ip_address` and your own fields, for example `plan` or `phone`. Your own fields go into `user.data`. No option is necessary.

- Passwords, tokens and other credentials become `[Filtered]`, also in nested fields. The SDK finds them by the name of the field, and by the form of the value.
- If you give an object of a class, only its `id` goes out. Give a plain object with the fields that you choose.
- `setUser(null)` removes the user. The event keeps the IP address of the request.

CAUTION: Do not give a full row of a database. Prisma, Drizzle, `pg`, Knex and `lean()` of Mongoose return a row as a plain object, and then each column goes out. The SDK cannot know that a column with the name `pw_digest` is a secret. Select the fields:

```js
// Not safe: each column of the row goes out.
Mothtrap.setUser(row);

// Safe: only these two fields go out.
Mothtrap.setUser({ id: row.id, username: row.username });
```

If your code gives no user, the SDK looks at `req.user` of Express, which Passport sets. It then sends only the `id`. The options `sendUserEmail` and `sendUserName` add the other fields. They do not change a user that you give. The SDK does not find the user of Fastify, Koa, Hono or Nest.

The SDK runs no code of your app, so it does not read a getter. The `id` of a Mongoose or Sequelize model is a getter, so the SDK does not find this user. Call `setUser` in a middleware after the sign-in:

```js
app.use((req, res, next) => {
  if (req.user) Mothtrap.setUser({ id: String(req.user.id) });
  next();
});
```

With `debug`, the console tells one time that the SDK found a user with no plain `id`. If the `id` of `req.user` is an email address, the SDK sends it only with `sendUserEmail`. If this `id` is a secret, the SDK does not send it. An `id` that you give has no such rule.

### The IP address behind a proxy

If a proxy or a load balancer is in front of your app, the address of the connection is the address of the proxy. The SDK does not read `X-Forwarded-For`, because any client can write it. Tell your framework which proxy it can trust:

```js
// Express, with one proxy. The SDK then reads req.ip.
app.set("trust proxy", 1);

// Fastify, with trustProxy: true. Give the address to the SDK.
app.addHook("preHandler", async (request) => {
  const { ip, user } = request;
  Mothtrap.setUser({ id: user?.id, username: user?.username, ip_address: ip });
});

// Koa, with app.proxy = true. Give the address to the SDK.
app.use(async (ctx, next) => {
  const { user } = ctx.state;
  Mothtrap.setUser({ id: user?.id, username: user?.username, ip_address: ctx.ip });
  await next();
});
```

## Frameworks

Each HTTP request has its own scope: the user, the tags and the breadcrumbs of one request do not go into the events of another request. The events also have the request data.

This is automatic with Node 20.20 or later in version 20, Node 22.22 or later in version 22, and Node 24 or later. With another version, or with HTTP/2, read [Versions of Node](https://github.com/amedina068/mothtrap-js/blob/main/docs/node-requests.md#versions-of-node).

### Express

Add `errorHandler()` after the routes and before your own error middleware:

```js
import express from "express";
import * as Mothtrap from "@mothtrap/node";

Mothtrap.init();

const app = express();

app.get("/orders/:id", async (req, res) => {
  res.json(await loadOrder(req.params.id));
});

app.use(Mothtrap.errorHandler());
app.listen(3000);
```

`errorHandler()` sends an error with no HTTP status, or with a status of 500 or more. To change this rule, use `errorHandler({ shouldHandle: (error) => error.status !== 404 })`. The transaction is the route template, for example `GET /orders/:id`.

### Fastify

```js
import Fastify from "fastify";
import * as Mothtrap from "@mothtrap/node";

Mothtrap.init();

const app = Fastify();
app.addHook("onRequest", async (request) => {
  const { url } = request.routeOptions;
  if (url) Mothtrap.setTransaction(`${request.method} ${url}`);
});
app.addHook("onError", async (request, reply, error) => {
  if (!(error.statusCode < 500)) Mothtrap.captureException(error);
});
```

### Koa, Hono and Nest

These frameworks catch the errors of the routes, so send them from an error hook:

```js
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

### Next.js

Put this code in `instrumentation.js`. Next.js then sends the errors of the server. In a route handler, you can also call `captureException`:

```js
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const Mothtrap = await import("@mothtrap/node");
  Mothtrap.init();
}

export async function onRequestError(error) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const Mothtrap = await import("@mothtrap/node");
  Mothtrap.captureException(error);
}
```

### node:http

```js
import { createServer } from "node:http";
import * as Mothtrap from "@mothtrap/node";

Mothtrap.init();

createServer(
  Mothtrap.wrapRequestHandler(async (req, res) => {
    res.end(await render(req));
  }),
).listen(3000);
```

The wrapper sends the errors of the listener, then throws them again.

### Jobs, timers and WebSockets

Run each job, each timer and each WebSocket message in `withScope`. Without it, a server ignores the user and the breadcrumbs of the job, and a script mixes the data of its jobs:

```js
worker.process(async (job) =>
  Mothtrap.withScope(async () => {
    Mothtrap.setTransaction(job.name);
    Mothtrap.setContext("job", { id: job.id, attempts: job.attemptsMade });
    await handle(job);
  }),
);
```

A timer or a queue worker that starts during a request keeps the URL, the user and the IP address of this request. To start it with no request, use a snapshot from the start of your app:

```js
import { AsyncLocalStorage } from "node:async_hooks";

// In a file that your app loads at start, not in a request. Node 18.16 or later.
const outside = AsyncLocalStorage.snapshot();

// In a request.
outside(() => setInterval(() => Mothtrap.withScope(cleanCarts), 60_000));
```

CAUTION: The callback API of a connection pool, for example `pool.query(sql, callback)`, can run in the scope of another request. Then an event has the data of the wrong user. Use the promise API: `await pool.query(sql)`. [Requests and scopes](https://github.com/amedina068/mothtrap-js/blob/main/docs/node-requests.md) has the other cases.

## Send events

```js
try {
  await charge(order);
} catch (error) {
  // The second argument applies to this event only.
  Mothtrap.captureException(error, { level: "warning", tags: { step: "payment" } });
}

// Mothtrap groups the events of one template in one issue.
Mothtrap.captureMessage("Order {order} failed", "error", { params: { order: 42 } });
```

| Function | Effect |
|---|---|
| `init(options?)` | Starts the SDK and returns the client. A second call replaces the first client. |
| `captureException(error, context?)` | Sends an error. Returns the event id, or `undefined` when the SDK dropped it. |
| `captureMessage(text, level?, context?)` | Sends a message. The default level is `info`. |
| `addBreadcrumb(breadcrumb)` | Adds a breadcrumb: `{ type, category, message, level, data }`. |
| `setUser(user \| null)` | Sets the user, or removes it. See [Identify the user](#identify-the-user). |
| `setTag(key, value)`, `setTags(tags)` | Sets tags. A key has 64 characters at most, a value 200. |
| `setContext(name, object \| null)` | Sets a context, for example `setContext("order", { id: 7 })`. |
| `setExtra(key, value)` | Sets other data. |
| `setFingerprint(parts \| null)` | Changes the group of the events. `{{ default }}` is the default group. |
| `setTransaction(name \| null)` | Sets the transaction, for example the route or the name of the job. |
| `withScope(callback)` | Runs the callback in a copy of the current scope. |
| `errorHandler(options?)` | Express error middleware. |
| `requestHandler()` | Express middleware that gives a scope to a request that has none. |
| `wrapRequestHandler(handler)` | Wraps a listener of `node:http` or `node:http2`. |
| `flush(timeoutMs?)` | Sends the queue now. Resolves `true` when nothing waits. |
| `close(timeoutMs?)` | Sends the queue, then stops the SDK. |
| `getClient()` | Returns the current client. |
| `isInApp(path)`, `parseStack(stack)` | Tools for frame paths and stack traces. |

`context` can have `level`, `tags`, `extra`, `contexts`, `fingerprint`, `mechanism` and `params`.

### Before the process ends

`process.exit()` and a signal such as `SIGTERM` lose the events of the last 5 seconds. Send the queue first:

```js
process.on("SIGTERM", async () => {
  server.close();
  await Mothtrap.close(2000);
  process.exit(0);
});
```

## Options

| Option | Default | Effect |
|---|---|---|
| `url` | `MOTHTRAP_URL` | The base URL of the Mothtrap server. See [HTTPS and internal hosts](#https-and-internal-hosts). |
| `key` | `MOTHTRAP_KEY` | The server key of the project. |
| `enabled` | `MOTHTRAP_ENABLED`, else `true` | `false` turns off all sends, for example in tests. |
| `environment` | `MOTHTRAP_ENVIRONMENT`, else `NODE_ENV`, else `production` | The environment of the events. |
| `release` | `MOTHTRAP_RELEASE` | The release of the events, for example a git SHA. |
| `dist` | none | The build of the release. |
| `serverName` | the host name | The server name in the events. `false` sends no name. |
| `tags` | none | Tags for all events, for example `{ region: "mx" }`. |
| `debug` | `MOTHTRAP_DEBUG`, else `false` | Logs each capture, each answer, and the cause for each event that does not go out. |
| `minLevel` | none | The lowest level that goes out: `debug`, `info`, `warning`, `error`, `critical` or `fatal`. |
| `ignoreErrors` | `[]` | Drops an error when `"Type: message"` contains the text, or a message when it contains the text. |
| `ignoreTransactions` | `[]` | Drops the events of these transactions. `*` matches each text. |
| `sampleRate` | `1` | The share of the events that go out, from 0 to 1. |
| `beforeSend` | none | `(event, hint) => event \| null`. Changes or drops each event. `hint.originalException` is the error. |
| `beforeBreadcrumb` | none | `(breadcrumb) => breadcrumb \| null`. Changes or drops each breadcrumb. |
| `breadcrumbs` | all on | `false`, or `{ console, http }`. `console` is a list of methods, by default `["warn", "error"]`. `http` is the outgoing requests. |
| `maxBreadcrumbs` | `50` | The breadcrumbs that each scope keeps. The maximum is 100. |
| `sendUserEmail` | `false` | Adds the `email` of the user that the SDK finds. |
| `sendUserName` | `false` | Adds the `username` and the `name` of the user that the SDK finds. |
| `sendUserIp` | `true` | Adds the [IP address](#the-ip-address-behind-a-proxy) of the client to the user. `false` sends no address. |
| `sendErrorProperties` | `false` | Sends all the own fields of an error, but no request, answer, header, body or config. |
| `requestBody` | `never` | `never`, `small` (10 KiB or less) or `always` (64 KiB or less). The SDK reads `req.body`, and never sends a file. |
| `requestHeaders` | `[]` | More request headers to send. |
| `scrub` | `true` | Replaces the values of sensitive keys, and known secrets in error texts, with `[Filtered]`. See [Privacy](#privacy). |
| `scrubAllow` | `[]` | Exact key names that `scrub` keeps, for example `max_tokens`. |
| `globalHandlers` | `true` | Sends uncaught exceptions and unhandled rejections. |
| `exitMode` | `node` | `node` ends the process as Node does. `always` always ends it. `never` never ends it. See [Uncaught errors](https://github.com/amedina068/mothtrap-js/blob/main/docs/node.md#uncaught-errors). |
| `shutdownTimeout` | `2000` | The time limit of the last send, in milliseconds. The maximum is 2000. |
| `stackTraceLimit` | `20` | The most frames of a stack. `false` does not change `Error.stackTraceLimit`. |
| `contextLines` | `5` | The source lines before and after each frame line, from 0 to 5. |
| `inAppInclude` | `[]` | Path prefixes of the frames that are in your app. |
| `inAppExclude` | `[]` | Path prefixes of the frames that are not in your app. |
| `projectRoot` | `process.cwd()` | Frame paths are relative to this folder. |
| `maxQueueSize` | `100` | The most events that wait. A full queue drops the new events. |
| `maxQueueBytes` | `10485760` | The most bytes of the events that wait. |
| `timeout` | `5000` | The time limit of one request, in milliseconds. The maximum is 10000. |
| `outagePause` | `60000` | The length of the outage pause, in milliseconds. |
| `compress` | `true` | Compresses a body larger than 1 KiB with gzip. |
| `fetch` | `node:http` or `node:https` | A function with the form of `fetch` that sends the requests, for example a mock in a test. |
| `sdk` | this package | The SDK name and version. Only for packages that use this SDK. |

`beforeSend` and `beforeBreadcrumb` cannot be `async`. If a hook throws, returns a promise or returns another value, the SDK drops the data and logs one line. To drop data with no line, return `null`. If `beforeSend` changes the `abs_path` of a frame, the event has no debug id for that file.

### HTTPS and internal hosts

The URL must start with `https://`, because each request has the server key. The SDK accepts `http://` only for these hosts:

- `localhost`, and a name with no dot, for example the Docker Compose service `http://mothtrap:8080`.
- A name that ends in `.localhost`, `.test`, `.internal` or `.local`.
- A loopback or private address: `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `::1` and `fc00::/7`.

Link-local addresses (`169.254.0.0/16`, `fe80::/10`) need `https://`. The SDK does no DNS lookup for this check. The URL must have no user name and no password.

For a proxy on Node 24 or later, set `NODE_USE_ENV_PROXY=1`.

## Choose what to report

```js
Mothtrap.init({
  ignoreErrors: ["AbortError", /^NotFoundError/],
  ignoreTransactions: ["GET /health*"],
  minLevel: "warning",
});
```

Each list takes texts and `RegExp` values. If an event is missing, set `debug: true` or `MOTHTRAP_DEBUG=1`, and read the cause in the console.

## Privacy

The events of a request have the IP address of the client. To turn it off, set `sendUserIp: false`.

By default, the SDK does not send:

- The email and the names of the user that it finds. The user of `setUser` goes out as you give it, with no credentials.
- The query string, the cookies and the body of a request.
- The environment variables, the local variables and the arguments of the calls.
- Request headers that are not in this list: `Accept`, `Accept-Language`, `Content-Type`, `Content-Length`, `Host`, `Origin`, `Referer`, `User-Agent` and `X-Request-Id`. `X-Forwarded-For` goes out only if you add it to `requestHeaders`.

`scrub` replaces the values of sensitive keys, such as `password` and `token`, with `[Filtered]`. It also replaces card numbers, known tokens and passwords in URLs, in the text of an error, a message or a console breadcrumb.

- In your tags, `extra`, contexts and breadcrumbs, `scrub` reads only the names of the keys. A secret in the text of a value goes out. Remove it in `beforeSend`.
- `scrub` cannot find each secret in a text, for example `the password is x`.
- In the user, `scrub` also reads the values. A card number, a known token or the password of a URL becomes `[Filtered]`.
- `scrubAllow` applies everywhere. Never give it the name of a credential.

[Node details](https://github.com/amedina068/mothtrap-js/blob/main/docs/node.md#scrub-rules) has all the rules.

## Source maps

If you build the app with TypeScript or a bundler, deploy the `.map` files with the app and start Node with this flag:

```sh
node --enable-source-maps dist/server.js
```

If Vite builds your server code, use the plugin [`@mothtrap/vite`](https://github.com/amedina068/mothtrap-js/tree/main/vite#readme) instead. For another build tool, do not upload the maps of a Node app to Mothtrap.

## When Mothtrap is down

The SDK sends in the background, so the app does not wait. It tries a failed batch again, 3 times at most. Then it drops the events and sends nothing for 60 seconds (`outagePause`). The events of this pause are lost, and the console has one line.

At the end of the process, the SDK waits 2 seconds at most (`shutdownTimeout`). [Node details](https://github.com/amedina068/mothtrap-js/blob/main/docs/node.md#answers-of-the-server) has the action for each answer of the server.

## Troubleshooting

| Console line or code | Fix |
|---|---|
| "The SDK has no URL or no key" | Set `MOTHTRAP_URL` and `MOTHTRAP_KEY`. Start Node with `--env-file=.env` if they are in `.env`. |
| "the app did not call init() first" | Call `init()` before the other code of the app. |
| "The URL must start with https://" | Use `https://`, or an [internal host](#https-and-internal-hosts). |
| "The URL has user info" | Remove the user name and the password from the URL. |
| "The key has a bad character" | Copy the key again, with no line break. |
| `missing_key`, `malformed_key` | Use the server key: `mts_` and 32 hex characters. |
| `invalid_key` | The key is wrong or rotated. Rotate the key on the Keys page, then use the new key. |
| `key_disabled` | Enable the key on the Keys page, or use another key. |
| `server_key_in_browser` | Find the proxy that adds an `Origin` header to the request. |
| `unknown_version` | Update the server. It is older than v0.4.0. |
| `item_too_large` | Put less data in `extra` and in the contexts. An event has 1 MiB at most. |
| `invalid_item` | Look at the changes that `beforeSend` makes in the event. |
| `rate_limited` | Raise the limit of the key on the Keys page, or use `sampleRate`. |
| "The SDK drops the events and sends nothing for 60 seconds" | Read the cause in the line. Make sure that `MOTHTRAP_URL` is correct. |
| "The SDK read RUSTYBAR_URL" | Rename the variable to `MOTHTRAP_URL`. The old names work until version 1.0.0. |
| "The SDK ignored the data of a request or a job" | Run the code in `withScope`. |
| "The SDK ignored data, or sent an event with no request" | Update Node, or use a [wrapper](https://github.com/amedina068/mothtrap-js/blob/main/docs/node-requests.md#versions-of-node). |
| An event has few frames | Set `stackTraceLimit` to a larger number. |
| The frames show the built file | Start Node with `--enable-source-maps`. |
| A frame has no source lines | Deploy the source files, or use `inAppInclude`. Only the 10 newest in-app frames have source lines. [Event data](https://github.com/amedina068/mothtrap-js/blob/main/docs/node.md#event-data) has the other limits. |
| Events are lost at the end of a script | Call `await Mothtrap.flush()` before `process.exit()`. |

After a refused key, the SDK sends nothing more in this process. Correct the cause and restart the app.

## Support

| SDK | Node | Protocol | Oldest Mothtrap server |
|---|---|---|---|
| 0.9 | 18 and later | 1.4 | v0.4.0. The debug ids need v0.12.0. |
| 0.4 to 0.8 | 18 and later | 1.3 | v0.4.0 |

The SDK works with ES modules, CommonJS and Bun, and has no dependencies.

[Changelog](https://github.com/amedina068/mothtrap-js/blob/main/node/CHANGELOG.md)

## License

MIT
