# @mothtrap/vue

Mothtrap (formerly rustybar) is a self-hosted error tracker. This package is the Mothtrap SDK for Vue 3. It sends the errors of Vue components to a self-hosted [Mothtrap](https://mothtrap.amedina.me) instance. It is on [npm](https://www.npmjs.com/package/@mothtrap/vue). It uses [`@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser) for the transport, the global handlers and the breadcrumbs.

## Support

| SDK | Protocol | Oldest server |
|---|---|---|
| 0.7.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |
| 0.6.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |
| 0.5.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |
| 0.4.x | 1.3 | v0.4.0. The allowed origins of a browser key need v0.6.0. The fields of linked errors need a server with protocol 1.3. |
| 0.3.0 | 1.1 | v0.4.0. The allowed origins of a browser key need v0.6.0. |
| 0.2.0 | 1.1 | v0.4.0 |

- Vue 3.3 and later.
- vue-router 4 and 5, as an option.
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

`createMothtrap` takes each option of [`@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser#options), and these three:

| Option | Default | Effect |
|---|---|---|
| `attachProps` | `false` | Sends the props of the component in `contexts.framework.props`. The values of sensitive keys become `[Filtered]`. See the caution below. |
| `logErrors` | `true` | Logs the error to the console when the app had no `errorHandler`. With `router`, it also logs the errors of the navigation. `false` turns off both. |
| `router` | none | The router of vue-router, the result of `createRouter()`. With another object, the plugin writes one line and continues without it. See "vue-router". |

CAUTION: Do not set `attachProps: true` if the props of a component can hold personal data. The scrub filters keys by name only, for example `password` or `token`. With Inertia, the props of a page often hold the user: the email, the phone number and the address. These values go to Mothtrap as they are.

## vue-router

vue-router catches the errors of a navigation, so Vue and the browser do not show them to the SDK. Examples are a lazy page that does not load after a deploy, and a guard that throws. Give the router to the plugin:

```js
const router = createRouter({ history: createWebHistory(), routes })

app.use(router)
app.use(createMothtrap({ url: 'https://errors.example.com', key: 'mtp_...', router }))
app.mount('#app')
```

- The SDK sends each error of a navigation one time, with `mechanism.type` `vue.router`. `contexts.navigation` has the path templates `from` and `to`.
- A redirect, and a navigation that a guard stops or that a newer navigation replaces, is not an error. The SDK does not send it.
- The transaction is the path template of the page, for example `/orders/:id`. It has no value of the user.
- Your own `router.onError` handlers continue to work. If a handler also calls `captureException`, the event arrives one time. The handler that runs first gives the event its `mechanism` and its contexts.
- vue-router logs an error to the console only when it has no `onError` handler. The plugin adds a handler, so the plugin logs the error in its place.
- If your own `onError` handler also logs the error, the console shows it two times. To prevent this, set `logErrors: false`. This option also turns off the log of the errors of components. To keep that log, set your own handler before `app.use`:

  ```js
  app.config.errorHandler = (error) => console.error(error)
  app.use(createMothtrap({ url: 'https://errors.example.com', key: 'mtp_...', router, logErrors: false }))
  ```

With Inertia, do not use this option. Use the Inertia helper.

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

## Source maps

Without a source map, the frames of a minified bundle have short names and one long line. To see your source in Mothtrap, set `release` in the options and upload the maps before the deploy. The upload needs Mothtrap v0.6.0 or later. ["Source maps"](https://github.com/amedina068/mothtrap-js/tree/main/browser#source-maps) of `@mothtrap/browser` has the steps and the commands.

## When Mothtrap is down

A Mothtrap server that is down or slow does not affect the page. The SDK drops the events and sends nothing for 60 seconds. See ["When Mothtrap is down"](https://github.com/amedina068/mothtrap-js/tree/main/browser#when-mothtrap-is-down) of `@mothtrap/browser`.

## Troubleshooting

The SDK logs each refusal of the server to the console with the prefix `[mothtrap]`. The [troubleshooting table of `@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser#troubleshooting) gives the fix for each error code.

If no event arrives from a component error:

1. Make sure that `app.use(createMothtrap(...))` comes before `app.mount`.
2. Make sure that no later code replaces `app.config.errorHandler`. Set your own handler before `app.use`. The plugin then calls it.

## License

MIT
