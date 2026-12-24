# @mothtrap/vue

Mothtrap (formerly rustybar) is a self-hosted error tracker. This package is the Mothtrap SDK for Vue 3. It sends the errors of Vue components to a self-hosted [Mothtrap](https://mothtrap.amedina.me) instance. It is on [npm](https://www.npmjs.com/package/@mothtrap/vue). It uses [`@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser) for the transport, the global handlers and the breadcrumbs.

## Support

| SDK | Protocol | Oldest server |
|---|---|---|
| 0.5.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |
| 0.4.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |
| 0.3.0 | 1.1 | v0.4.0. The allowed origins of a browser key need v0.6.0. |
| 0.2.0 | 1.1 | v0.4.0 |

- Vue 3.3 and later.
- Inertia (`@inertiajs/vue3`) 1, 2 and 3, as an option.
- Inertia SSR and Vue SSR: on the server, the plugin installs nothing.

## Install

```sh
npm install @mothtrap/browser @mothtrap/vue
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

4. In `resources/js/app.js` (or `app.ts`), install the plugin in `setup` of `createInertiaApp`:

   ```js
   import { createMothtrap } from '@mothtrap/vue'
   import { instrumentInertia } from '@mothtrap/vue/inertia'
   import { router } from '@inertiajs/vue3'

   // in setup({ el, App, props, plugin }):
   const app = createApp({ render: () => h(App, props) }).use(plugin)
   app.use(createMothtrap({
     url: import.meta.env.VITE_MOTHTRAP_URL,
     key: import.meta.env.VITE_MOTHTRAP_BROWSER_KEY,
     environment: import.meta.env.MODE,
     release: import.meta.env.VITE_MOTHTRAP_RELEASE,
   }))
   instrumentInertia(router, {
     user: (page) => (page.props.auth?.user ? { id: page.props.auth.user.id } : null),
   })
   app.mount(el)
   ```

The SSR entry (`resources/js/ssr.js`) needs no change. On the SSR server, the plugin installs nothing and sends nothing.

CAUTION: Never put the server key (`mts_...`) in a `VITE_` variable. Vite copies each `VITE_` variable into the public bundle. The server refuses a server key from a browser page.

## Quick start without Inertia

```js
import { createApp } from 'vue'
import { createMothtrap } from '@mothtrap/vue'
import App from './App.vue'

const app = createApp(App)
app.use(createMothtrap({ url: 'https://errors.example.com', key: 'mtp_...' }))
app.mount('#app')
```

## The plugin

`createMothtrap(options)` returns a Vue plugin. `app.use` does these steps:

1. It calls `init` of `@mothtrap/browser` with the options. The SDK name in each batch is `mothtrap.javascript.vue`, with the packages `npm:@mothtrap/vue` and `npm:@mothtrap/browser` and the integration `vue.error_handler`.
2. It sets `app.config.errorHandler`. The handler sends the error with `mechanism.type` `vue.error_handler` and `contexts.framework`:

   ```json
   {
     "name": "vue",
     "version": "3.5.13",
     "component": "CheckoutForm",
     "lifecycle": "mounted hook",
     "parents": ["CheckoutPage"]
   }
   ```

3. The handler then calls the `errorHandler` that the app had before. If the app had no handler, it logs the error to the console, as Vue does.

In a production build of Vue, `lifecycle` is the short error code of Vue, for example `https://vuejs.org/error-reference/#runtime-1`.

The component name comes from `name`, then from the name of `<script setup>`, then from the file name. A root component with no name is `Root`.

## Options

`createMothtrap` takes each option of [`@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser#options), and these two:

| Option | Default | Effect |
|---|---|---|
| `attachProps` | `false` | Sends the props of the component in `contexts.framework.props`. The values of sensitive keys become `[Filtered]`. See the caution below. |
| `logErrors` | `true` | Logs the error to the console when the app had no `errorHandler`. |

CAUTION: Do not set `attachProps: true` if the props of a component can hold personal data. The scrub filters keys by name only, for example `password` or `token`. With Inertia, the props of a page often hold the user: the email, the phone number and the address. These values go to Mothtrap as they are.

## The Inertia helper

`instrumentInertia(router, options)` from `@mothtrap/vue/inertia`:

- adds a `navigation` breadcrumb (`inertia.navigate`) on each visit, with `from`, `to` (the path with no query string) and `component`.
- sets the transaction to the page component, for example `Checkout/Show`.
- sets the user from the page props with the `user` function. A page with no user clears the user.
- adds an `error` breadcrumb when a visit gets a response that is not an Inertia response, or when a visit fails. The message of a failed visit has no query string, no fragment and no user info in its URLs.

| Option | Default | Effect |
|---|---|---|
| `user` | none | `(page) => ({ id }) \| null`. Returns the user of the page. |
| `transaction` | `true` | Sets the transaction to the page component. |

The helper returns a function that removes its listeners. On the SSR server, it does nothing.

## The browser API

The package exports the full API of `@mothtrap/browser`: `captureException`, `captureMessage`, `addBreadcrumb`, `setUser`, `setTag`, `setContext`, `setExtra`, `setFingerprint`, `setTransaction`, `flush` and `close`.

```js
import { captureException } from '@mothtrap/vue'
```

## When Mothtrap is down

A Mothtrap server that is down or slow does not affect the page. The SDK drops the events and sends nothing for 60 seconds. See ["When Mothtrap is down"](https://github.com/amedina068/mothtrap-js/tree/main/browser#when-mothtrap-is-down) of `@mothtrap/browser`.

## Troubleshooting

The SDK logs each refusal of the server to the console with the prefix `[mothtrap]`. The [troubleshooting table of `@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser#troubleshooting) gives the fix for each error code.

If no event arrives from a component error:

1. Make sure that `app.use(createMothtrap(...))` comes before `app.mount`.
2. Make sure that no later code replaces `app.config.errorHandler`. Set your own handler before `app.use`. The plugin then calls it.

## License

MIT
