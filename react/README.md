# @mothtrap/react

The React SDK of [Mothtrap](https://mothtrap.amedina.me), a self-hosted error tracker. It sends the errors of React components, and all the other errors of the page, to your Mothtrap server.

[npm](https://www.npmjs.com/package/@mothtrap/react) · [Mothtrap server](https://github.com/amedina068/mothtrap) · [Website](https://mothtrap.amedina.me) · [CLI](https://github.com/amedina068/mothtrap-cli) · [Protocol](https://github.com/amedina068/mothtrap-protocol) · Other SDKs: [Browser](https://github.com/amedina068/mothtrap-js/tree/main/browser), [Vue](https://github.com/amedina068/mothtrap-js/tree/main/vue), [Node.js](https://github.com/amedina068/mothtrap-js/tree/main/node), [PHP](https://github.com/amedina068/mothtrap-php), [Laravel](https://github.com/amedina068/mothtrap-laravel), [Python](https://github.com/amedina068/mothtrap-python), [Rust](https://github.com/amedina068/mothtrap-rust), [Go](https://github.com/amedina068/mothtrap-go)

## Install

```sh
npm install @mothtrap/browser @mothtrap/react
```

## Quick start

1. In Mothtrap, open the **Keys** page of the project and copy the browser key (`mtp_...`).
2. Call `init` before the first render, and put the app in an `ErrorBoundary`:

   ```jsx
   import { createRoot } from 'react-dom/client'
   import { ErrorBoundary, init, reactErrorHandler } from '@mothtrap/react'
   import App from './App'

   init({ url: 'https://errors.example.com', key: 'mtp_...' })

   // reactErrorHandler() is for React 19. On React 18, use createRoot(element).
   createRoot(document.getElementById('root'), reactErrorHandler()).render(
     <ErrorBoundary fallback={<p>Something went wrong.</p>}>
       <App />
     </ErrorBoundary>,
   )
   ```

CAUTION: Never put the server key (`mts_...`) in the front end, for example in a `VITE_` variable. A server key is a secret.

## Make sure that it works

Add this component inside the `ErrorBoundary`, then load the page:

```jsx
function Broken() {
  throw new Error('Mothtrap works')
}
```

The page shows the fallback, and the error is in the issues of the project after some seconds. If it is not there, read [Troubleshooting](#troubleshooting). A new key works after about 10 seconds.

## Identify the user

Call `setUser` when you know the user, and again after a sign-in or a sign-out:

```jsx
import { useEffect } from 'react'
import { setUser } from '@mothtrap/react'

// Call this hook in one component near the root. user is the user of your app, or null.
export function useMothtrapUser(user) {
  useEffect(() => {
    setUser(user ? { id: user.id, username: user.username } : null)
  }, [user])
}
```

With Inertia, use the `user` option of [`instrumentInertia`](#inertia).

Your code decides. Each field that you give goes out: `id`, `email`, `username`, `name`, `ip_address` and your own fields, for example `plan` or `phone`. Your own fields go into `user.data`. No option is necessary.

- Passwords, tokens and other credentials become `[Filtered]`, also in nested fields. The SDK finds them by the name of the field.
- If you give an object of a class, only its `id` goes out. Give a plain object with the fields that you choose.
- `setUser(null)` removes the user. The event keeps the IP address of the request.

CAUTION: Do not give a full row of a database. Usually, a row in the browser is a plain object, and then each column goes out. The SDK cannot know that a column with the name `pw_digest` is a secret. Select the fields:

```js
// Not safe: each column of the row goes out.
setUser(row)

// Safe: only these two fields go out.
setUser({ id: row.id, username: row.username })
```

The SDK itself finds no user.

## Inertia

1. Add the values to `.env`:

   ```dotenv
   VITE_MOTHTRAP_URL="${MOTHTRAP_URL}"
   VITE_MOTHTRAP_BROWSER_KEY=mtp_...
   VITE_MOTHTRAP_RELEASE="${MOTHTRAP_RELEASE}"
   ```

2. Change `resources/js/app.jsx`:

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
     user: ({ props: { auth } }) =>
       auth?.user ? { id: auth.user.id, username: auth.user.username } : null,
   })

   createInertiaApp({
     resolve: (name) => import.meta.glob('./pages/**/*.jsx', { eager: true })[`./pages/${name}.jsx`],
     setup({ el, App, props }) {
       createRoot(el, reactErrorHandler()).render(
         <ErrorBoundary fallback={<p>Something went wrong.</p>}>
           <App {...props} />
         </ErrorBoundary>,
       )
     },
   })
   ```

CAUTION: Do not return `page.props.auth.user` as it is. Then each field that the server put in the props goes out, for example the email and the phone number.

The SSR entry (`resources/js/ssr.jsx`) needs no change.

`instrumentInertia` adds a breadcrumb for each visit and each failed visit. It returns a function that removes its listeners.

| Option | Default | Effect |
|---|---|---|
| `user` | none | `(page) => user \| null`. Sets the user of each page. |
| `transaction` | `true` | Sets the transaction to the page component, for example `Checkout/Show`. |

An error in the first render of the first page has no user and no transaction.

## Next.js

With Next.js 15.3 or later, start the SDK in `instrumentation-client.js`, in the root of the project or in `src`:

```js
import { init } from '@mothtrap/react'

init({
  url: process.env.NEXT_PUBLIC_MOTHTRAP_URL,
  key: process.env.NEXT_PUBLIC_MOTHTRAP_BROWSER_KEY,
  release: process.env.NEXT_PUBLIC_MOTHTRAP_RELEASE,
})
```

With an older version, put the same `init` call in a client component. Render this component in the root layout, before `children`:

```jsx
// app/mothtrap.jsx
'use client'
import { init } from '@mothtrap/react'

init({
  url: process.env.NEXT_PUBLIC_MOTHTRAP_URL,
  key: process.env.NEXT_PUBLIC_MOTHTRAP_BROWSER_KEY,
  release: process.env.NEXT_PUBLIC_MOTHTRAP_RELEASE,
})

export function Mothtrap() {
  return null
}
```

Next.js catches the render errors, so send them from `app/error.js`:

```jsx
// app/error.js
'use client'
import { captureException } from '@mothtrap/react'
import { useEffect } from 'react'

export default function ErrorPage({ error }) {
  useEffect(() => {
    captureException(error)
  }, [error])
  return <p>Something went wrong.</p>
}
```

Do the same in `app/global-error.js`. That file replaces the root layout, so it must also return `<html>` and `<body>`.

A server component can render `ErrorBoundary`. Give a node to its `fallback` there, not a function or a component. The package does not send the errors of the Next.js server.

### Source maps of Next.js

The Mothtrap CLI 0.3.0 or later uploads the maps of a Next.js build. [Source maps: Next.js](https://github.com/amedina068/mothtrap-js/blob/main/docs/source-maps.md#nextjs) has the steps.

## The error boundary

`ErrorBoundary` sends the errors of its children with the name of the component and the component stack. It never sends props or state. The errors of event handlers, timers and promises go out through the global handlers.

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

| Prop | Default | Effect |
|---|---|---|
| `fallback` | `null` | A node, or a function or a component that gets `{ error, componentStack, resetError }`. |
| `onError` | none | `(error, componentStack, eventId) => void`. Runs after the SDK sends the error. |
| `onReset` | none | `(error, componentStack) => void`. Runs when `resetError` clears the error. |
| `tags` | none | Tags for the event of this boundary. |
| `contexts` | none | Contexts for the event of this boundary, for example `{ order: { id: 7 } }`. |

In the first render of a `fallback` function, `componentStack` is `""`.

`withErrorBoundary` wraps a component. Its options are the props of the boundary:

```jsx
import { withErrorBoundary } from '@mothtrap/react'

export default withErrorBoundary(CheckoutForm, { fallback: <p>The form is not available.</p> })
```

## The root error handlers (React 19)

`reactErrorHandler()` gives the options of `createRoot` and `hydrateRoot`. It sends the errors with no boundary and the errors that a boundary of your app catches. It also sends the errors that React recovers from, for example a hydration mismatch.

```jsx
hydrateRoot(el, <App />, reactErrorHandler({ logErrors: false }))
```

| Option | Default | Effect |
|---|---|---|
| `onUncaughtError` | none | Your handler. It runs after the send, and the SDK does not log the error. |
| `onCaughtError` | none | Your handler, as above. |
| `onRecoverableError` | none | Your handler, as above. |
| `logErrors` | `true` | Logs the error to the console when the option has no handler of your own. |

CAUTION: With these handlers, React does not send an uncaught render error to `window`. If a `window` `error` listener of your app needs this error, call its code from `onUncaughtError`.

On React 18, use only the `ErrorBoundary`. React 18 reads only `onRecoverableError`.

## Options

`init` takes each option of [`@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser#options), and adds none. Import `init` from `@mothtrap/react`, not from `@mothtrap/browser`.

The package also exports the other functions of `@mothtrap/browser`, for example `captureException`, `captureMessage`, `addBreadcrumb`, `setUser`, `setTag` and `flush`:

```js
import { captureException, setUser } from '@mothtrap/react'
```

The README of `@mothtrap/browser` also has:

- [What to report](https://github.com/amedina068/mothtrap-js/tree/main/browser#choose-what-to-report) and [privacy](https://github.com/amedina068/mothtrap-js/tree/main/browser#privacy)
- [Source maps with Vite](https://github.com/amedina068/mothtrap-js/tree/main/vite#readme)
- [The Content Security Policy](https://github.com/amedina068/mothtrap-js/tree/main/browser#content-security-policy)

## When Mothtrap is down

The page does not wait for Mothtrap. After a failed send and its retries, the SDK drops the events and sends nothing for 60 seconds. See [When Mothtrap is down](https://github.com/amedina068/mothtrap-js/tree/main/browser#when-mothtrap-is-down).

## Troubleshooting

The SDK logs its problems to the console with the prefix `[mothtrap]`. The [table of `@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser#troubleshooting) has the fix for each code.

| Problem | Fix |
|---|---|
| No event from a component error | Call `init` before the first render, and put an `ErrorBoundary` of this package above the component. |
| No event, and your app has its own boundary | On React 19, use `reactErrorHandler()`. |
| The event has no component stack and no `tags` | This occurs on React 18 in development mode. The production mode sends them. |
| The component names are short, for example `Xe` | The minifier changes the names in a production build. |

## Support

| SDK | React | Protocol | Oldest Mothtrap server |
|---|---|---|---|
| 0.9 | 18, 19 | 1.4 | v0.4.0. The allowed origins of a key need v0.6.0, and the debug ids need v0.12.0. |
| 0.4 to 0.8 | 18, 19 | 1.3 | v0.4.0. The allowed origins of a key need v0.6.0. |

The package also works with Inertia (`@inertiajs/react`) 1, 2 and 3, and with SSR. On a server, `init` does nothing.

[Changelog](https://github.com/amedina068/mothtrap-js/blob/main/react/CHANGELOG.md)

## License

MIT
