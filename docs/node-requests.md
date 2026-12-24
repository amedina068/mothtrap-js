# Requests and scopes in Node

This page is for `@mothtrap/node`. The [README](../node#readme) has the setup of each framework.

## The scope of a request

- The scope starts as a copy of the global scope. Set the data for all events, for example a tag with the region, before the server starts.
- The scope stays with the async work that the request starts, for example a promise or a timer.
- The scope keeps the breadcrumbs, `extra` and the contexts until the connection closes or gets a new request. So do not put large objects there.
- After the response, an event has the URL and the headers of the request, but no body.

## Versions of Node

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

Without an automatic scope or a wrapper, the SDK still sends the errors. But it ignores the user, the breadcrumbs and the other data of a request, and logs one line. Node 24 before 24.13 with the flag `--no-async-context-frame` is also in this group.

The wrapper for Express and Nest is `requestHandler()`. Add it before the routes. For each other framework, use `wrapRequestHandler()`:

```js
import { createServer } from "node:http";

app.use(Mothtrap.requestHandler()); // Express

const app = Fastify({
  serverFactory: (handler) => createServer(Mothtrap.wrapRequestHandler(handler)),
});

createServer(Mothtrap.wrapRequestHandler(koa.callback())).listen(3000); // Koa
```

CAUTION: The Node versions of the first row have the fault CVE-2025-59466. With a wrapper or `withScope` on these versions, an endless recursion can stop the process, and no `catch` can prevent it. Update Node to 20.20.0, 22.22.0, 24.13.0 or later.

## The transaction in Express

The SDK finds the route template in Express 4 and 5, with the path of each router, for example `GET /shops/:shop/orders/:id`. If the SDK is not certain of the template, the event has no transaction. These are the usual cases:

- The path of a route is a regular expression or a list, or the path of a router is a regular expression.
- The path of a router has a parameter, with Express 5 before 5.3.
- In Express 4, the path of a router is a list, or has text and a parameter in one part, for example `/shop-:id`.
- One router has two mount paths that match the URL.
- The route is in an app inside a router (`router.use(otherApp)`), or an error leaves the app of the route.

In these cases, call `setTransaction`.

## Callbacks in the scope of another request

Some objects start in one request and then serve other requests. Their callbacks have the scope of the first request:

- The callback API of a connection pool, for example `pool.query(sql, callback)` of `pg` or `mysql2`.
- The listeners of an `EventEmitter` that more than one request uses.
- A cache or a loader that answers more than one request with one promise.
- The `clientError` listener of a server, on Node 20 from 20.20 and Node 22 from 22.22.

CAUTION: In such a callback, `setUser` changes the scope of the other request, and `captureException` sends the data of the other request.

Use one of these solutions:

- Use the promise API: `await pool.query(sql)`.
- Bind the callback: `pool.query(sql, AsyncResource.bind(callback))`, with `AsyncResource` of `node:async_hooks`. For `clientError`, bind the listener when you make the server. Do not use `withScope` there.
- In Express, add `app.use(Mothtrap.requestHandler())` after the middleware that uses the callback.

`errorHandler()` always uses the scope of the request that it gets.

## Code with no scope

This code has no scope of its own:

- A WebSocket, or another connection after an HTTP upgrade.
- A cron job, a `setInterval` or a queue consumer.
- A `data` listener of a request body on Node 24 and later. The `end` listener and `for await` have the scope.

Run it in `withScope`:

```js
socket.on("message", (data) => {
  Mothtrap.withScope(() => {
    Mothtrap.setUser({ id: socket.userId });
    handleMessage(data);
  });
});
```

In a process that is a server, these functions have this effect outside of a scope:

| Function | Effect |
|---|---|
| `setUser`, `addBreadcrumb`, `setExtra`, `setFingerprint`, `setTransaction` | The SDK ignores the data and logs one line. |
| `setTag`, `setTags`, `setContext` | They change the global scope, so the data goes into the events of all the requests. Do not put personal data there. |

CAUTION: With HTTP/2 on Node 20 from 20.20, 24.0 and 24.1, use `wrapRequestHandler`. Without it, the tag of one request goes into the events of the next requests, with no log line.
