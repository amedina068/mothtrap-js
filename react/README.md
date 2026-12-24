# @mothtrap/react

Mothtrap (formerly rustybar) is a self-hosted error tracker. This package is the Mothtrap SDK for React. It sends the errors of React components to a self-hosted [Mothtrap](https://mothtrap.amedina.me) instance. It is on [npm](https://www.npmjs.com/package/@mothtrap/react). It uses [`@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser) for the transport, the global handlers and the breadcrumbs.

## Support

| SDK | Protocol | Oldest server |
|---|---|---|
| 0.5.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |
| 0.4.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |

- React 18 and React 19.
- The root error handlers (`reactErrorHandler`) need React 19.
- Inertia (`@inertiajs/react`) 1, 2 and 3, as an option.
- Inertia SSR and React SSR: on the server, `init` starts nothing and sends nothing.
- Next.js with the App Router: a server component can import `ErrorBoundary`. See "Next.js".

## Install

```sh
npm install @mothtrap/browser @mothtrap/react
```

## Quick start with Inertia

1. Open the project in Mothtrap. Open the Keys page.
2. Copy the browser key (`mtp_...`).
3. Add the values to `.env`:

   ```dotenv
   VITE_MOTHTRAP_URL="${MOTHTRAP_URL}"
   VITE_MOTHTRAP_BROWSER_KEY=mtp_...
   VITE_MOTHTRAP_RELEASE="${MOTHTRAP_RELEASE}"
   ```

4. In `resources/js/app.jsx` (or `app.tsx`), start the SDK before `createInertiaApp`. Then put the app in an `ErrorBoundary`:

   ```jsx
   import { createInertiaApp, router } from '@inertiajs/react'
   import { createRoot } from 'react-dom/client'
   import { ErrorBoundary, init, reactErrorHandler } from '@mothtrap/react'
   import { instrumentInertia } from '@mothtrap/react/inertia'

   init({
     url: import.meta.env.VITE_MOTHTRAP_URL,
     key: import.meta.env.VITE_MOTHTRAP_BROWSER_KEY,
     environment: import.meta.env.MODE,
     release: import.meta.env.VITE_MOTHTRAP_RELEASE,
   })
   instrumentInertia(router, {
     user: (page) => (page.props.auth?.user ? { id: page.props.auth.user.id } : null),
   })

   createInertiaApp({
     resolve: (name) => import.meta.glob('./pages/**/*.jsx', { eager: true })[`./pages/${name}.jsx`],
     setup({ el, App, props }) {
       // reactErrorHandler() is for React 19. On React 18, use createRoot(el).
       createRoot(el, reactErrorHandler()).render(
         <ErrorBoundary fallback={<p>Something went wrong.</p>}>
           <App {...props} />
         </ErrorBoundary>,
       )
     },
   })
   ```

The SSR entry (`resources/js/ssr.jsx`) needs no change. If it also calls `init`, `init` starts nothing on the SSR server.

CAUTION: Never put the server key (`mts_...`) in a `VITE_` variable. Vite copies each `VITE_` variable into the public bundle. The server refuses a server key from a browser page.

## Quick start without Inertia

```jsx
import { createRoot } from 'react-dom/client'
import { ErrorBoundary, init } from '@mothtrap/react'
import App from './App'

init({ url: 'https://errors.example.com', key: 'mtp_...' })

createRoot(document.getElementById('root')).render(
  <ErrorBoundary fallback={<p>Something went wrong.</p>}>
    <App />
  </ErrorBoundary>,
)
```

## Next.js

The package has the `"use client"` directive. Thus a server component, for example a `layout.jsx`, can render `ErrorBoundary` with no file of your own. Next.js cannot send a function from a server component to a client component. So give `fallback` a node there, not a function.

Start the SDK in `instrumentation-client.js`, at the root of the project:

```js
import { init } from '@mothtrap/react'

init({
  url: process.env.NEXT_PUBLIC_MOTHTRAP_URL,
  key: process.env.NEXT_PUBLIC_MOTHTRAP_BROWSER_KEY,
})
```

The package sends the errors of the browser only. It does not send the errors of the Next.js server.

## init

`init(options)` calls `init` of `@mothtrap/browser` with the options. The SDK name in each batch is `mothtrap.javascript.react`, with the packages `npm:@mothtrap/react` and `npm:@mothtrap/browser` and the integrations `react.error_boundary` and `react.error_handler`.

Use `init` of `@mothtrap/react`, not `init` of `@mothtrap/browser`. The two functions take the same options. Only the SDK name and the packages are different.

`init` takes each option of [`@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser#options). It adds no option of its own.

## The error boundary

`ErrorBoundary` catches the errors of its children in a render, in a lifecycle method and in an effect. It sends the error with `mechanism.type` `react.error_boundary` and `contexts.framework`:

```json
{
  "name": "react",
  "version": "19.2.0",
  "component": "CheckoutForm",
  "component_stack": "at CheckoutForm (https://shop.example/assets/app.js:1:200)\n    at section\n    at ErrorBoundary (https://shop.example/assets/app.js:1:900)"
}
```

Then it renders the fallback. React does not send the errors of event handlers, of `setTimeout` callbacks or of promises to an error boundary. The global handlers of `@mothtrap/browser` send these errors.

In a production build of React, the component names are short names from the minifier, for example `Xe`.

| Prop | Default | Effect |
|---|---|---|
| `fallback` | `null` | Renders after an error. A node, or a function that gets `{ error, componentStack, resetError }`. |
| `onError` | none | `(error, componentStack, eventId) => void`. Runs after the SDK sends the error. `eventId` is `undefined` when the SDK sent nothing. |
| `onReset` | none | `(error, componentStack) => void`. Runs when `resetError` clears the error, before the children render again. |
| `tags` | none | Tags for the event of this boundary, for example `{ section: 'checkout' }`. They add to the tags of the scope. |
| `contexts` | none | Contexts for the event of this boundary, for example `{ order: { id: 7 } }`. They add to the contexts of the scope. |

```jsx
<ErrorBoundary
  tags={{ section: 'checkout' }}
  fallback={({ resetError }) => (
    <button type="button" onClick={resetError}>
      Try again
    </button>
  )}
>
  <CheckoutForm />
</ErrorBoundary>
```

In the first render of a fallback function, `componentStack` is `""`. React gives the component stack after the fallback renders. The fallback then renders again with the stack.

The boundary sends no props and no state of a component.

## withErrorBoundary

`withErrorBoundary(Component, options)` wraps a component in an `ErrorBoundary`. `options` are the props of the boundary, with no `children`.

```jsx
import { withErrorBoundary } from '@mothtrap/react'

export default withErrorBoundary(CheckoutForm, { fallback: <p>The form is not available.</p> })
```

## The root error handlers (React 19)

`reactErrorHandler(options)` returns the options `onUncaughtError`, `onCaughtError` and `onRecoverableError` for `createRoot` and `hydrateRoot`. These root options are in React 19 only. React 18 reads only `onRecoverableError`.

```jsx
createRoot(el, reactErrorHandler()).render(<App />)
hydrateRoot(el, <App />, reactErrorHandler())
```

| Root option | Event |
|---|---|
| `onUncaughtError` | An error that no error boundary caught. `mechanism.type` is `react.uncaught_error`. |
| `onCaughtError` | An error that an error boundary of the app caught. `mechanism.type` is `react.caught_error`. If an `ErrorBoundary` of this package caught the error, the boundary sends it, and the handler sends nothing. |
| `onRecoverableError` | An error that React recovered from, for example a hydration mismatch. `mechanism.type` is `react.recoverable_error`, with `handled: true`. |

Each event has `contexts.framework` with the component stack.

CAUTION: With `onUncaughtError`, React does not send an uncaught render error to `window`. Thus a `window` `error` listener of the app, or of another tool, does not get this error. If the app needs that listener, call its code from the option `onUncaughtError`.

When a root has these options, React does not log the errors to the console. Thus each handler logs the error with `console.error`, as React does when the root has no handler.

| Option | Default | Effect |
|---|---|---|
| `onUncaughtError` | none | Your handler. It runs after the SDK sends the error. Then the SDK does not log the error. |
| `onCaughtError` | none | Your handler, as above. |
| `onRecoverableError` | none | Your handler, as above. |
| `logErrors` | `true` | Logs the error to the console when the option has no handler of your own. |

## One event for each error

React can show one error to more than one handler. The SDK sends one event for each error:

- The core keeps each error object that it sent, and drops the same object the next time.
- The core drops an unhandled error with the same title and the same newest frame as an unhandled error of the last second.
- `onCaughtError` sends nothing for an error that an `ErrorBoundary` of this package caught.

React 18 in development mode renders a failed component a second time inside a fake DOM event. The browser then reports the error to `window`, before the error boundary gets it. Thus the global handler sends the event first, with `mechanism.type` `onerror`. The event has no component stack and no `tags` or `contexts` of the boundary. The boundary then sends nothing, and `onError` gets no event id.

React 18 in production mode and React 19 do not do this. With these versions, the boundary sends the event.

## The Inertia helper

`instrumentInertia(router, options)` from `@mothtrap/react/inertia`:

- adds a `navigation` breadcrumb (`inertia.navigate`) on each visit, with `from`, `to` (the path with no query string) and `component`.
- sets the transaction to the page component, for example `Checkout/Show`.
- sets the user from the page props with the `user` function. A page with no user clears the user.
- adds an `error` breadcrumb when a visit gets a response that is not an Inertia response, or when a visit fails. The message of a failed visit has no query string, no fragment and no user info in its URLs.

| Option | Default | Effect |
|---|---|---|
| `user` | none | `(page) => ({ id }) \| null`. Returns the user of the page. |
| `transaction` | `true` | Sets the transaction to the page component. |

The helper returns a function that removes its listeners. On the SSR server, it does nothing.

The helper is the same code as the helper of `@mothtrap/vue/inertia`.

## The browser API

The package exports the full API of `@mothtrap/browser`: `captureException`, `captureMessage`, `addBreadcrumb`, `setUser`, `setTag`, `setContext`, `setExtra`, `setFingerprint`, `setTransaction`, `getClient`, `flush` and `close`. The `init` of this package replaces the `init` of `@mothtrap/browser`.

```js
import { captureException, setUser } from '@mothtrap/react'
```

## Source maps

Without a source map, the frames of a minified bundle have short names and one long line. To see your source in Mothtrap:

1. Set `release` in the options. Use the same text for the upload, for example the git SHA.
2. Set `build.sourcemap` to `'hidden'` in `vite.config.js`, then build.
3. Before the deploy, upload the `.map` files with an API token that has the ability `releases:write`. For a Laravel app, the folder is `public/build/assets` and the prefix is `~/build/assets/`.
4. Delete the `.map` files, so that the deploy does not make your source public.

["Source maps"](https://github.com/amedina068/mothtrap-js/tree/main/browser#source-maps) of `@mothtrap/browser` has the commands.

## When Mothtrap is down

A Mothtrap server that is down or slow does not affect the page. The SDK drops the events and sends nothing for 60 seconds. See ["When Mothtrap is down"](https://github.com/amedina068/mothtrap-js/tree/main/browser#when-mothtrap-is-down) of `@mothtrap/browser`.

## Troubleshooting

The SDK logs each refusal of the server to the console with the prefix `[mothtrap]`. The [troubleshooting table of `@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser#troubleshooting) gives the fix for each error code.

If no event arrives from a component error:

1. Make sure that `init` runs before the first render.
2. Make sure that an `ErrorBoundary` of this package is above the component.
3. If an error boundary of the app catches the error, use `reactErrorHandler()` on React 19.

If the event has no component stack, the app can use React 18 in development mode. See "One event for each error".

## License

MIT
