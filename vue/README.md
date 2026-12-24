# @mothtrap/vue

The Vue 3 SDK of [Mothtrap](https://mothtrap.amedina.me), a self-hosted error tracker. It sends the errors of Vue components, and all the other errors of the page, to your Mothtrap server.

[npm](https://www.npmjs.com/package/@mothtrap/vue) · [Mothtrap server](https://github.com/amedina068/mothtrap) · [Website](https://mothtrap.amedina.me) · Other SDKs: [Browser](https://github.com/amedina068/mothtrap-js/tree/main/browser), [React](https://github.com/amedina068/mothtrap-js/tree/main/react), [Node.js](https://github.com/amedina068/mothtrap-js/tree/main/node), [PHP](https://github.com/amedina068/mothtrap-php), [Laravel](https://github.com/amedina068/mothtrap-laravel), [Python](https://github.com/amedina068/mothtrap-python)

## Install

```sh
npm install @mothtrap/browser @mothtrap/vue
```

## Quick start

1. In Mothtrap, open the **Keys** page of the project and copy the browser key (`mtp_...`).
2. Add the plugin before `app.mount`:

   ```js
   import { createApp } from 'vue'
   import { createMothtrap } from '@mothtrap/vue'
   import App from './App.vue'

   const app = createApp(App)
   app.use(createMothtrap({ url: 'https://errors.example.com', key: 'mtp_...' }))
   app.mount('#app')
   ```

CAUTION: Never put the server key (`mts_...`) in the front end, for example in a `VITE_` variable. A server key is a secret.

## Make sure that it works

Add this line to the `<script setup>` of a component, then load the page:

```js
throw new Error('Mothtrap works')
```

The error is in the issues of the project after some seconds. If it is not there, read [Troubleshooting](#troubleshooting). A new key works after about 10 seconds.

## Inertia

1. Add the values to `.env`:

   ```dotenv
   VITE_MOTHTRAP_URL="${MOTHTRAP_URL}"
   VITE_MOTHTRAP_BROWSER_KEY=mtp_...
   VITE_MOTHTRAP_RELEASE="${MOTHTRAP_RELEASE}"
   ```

2. In `resources/js/app.js`, add the plugin in `setup` of `createInertiaApp`:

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

The SSR entry (`resources/js/ssr.js`) needs no change.

`instrumentInertia` adds a breadcrumb for each visit and each failed visit. It returns a function that removes its listeners.

| Option | Default | Effect |
|---|---|---|
| `user` | none | `(page) => ({ id }) \| null`. Sets the user of each page. |
| `transaction` | `true` | Sets the transaction to the page component, for example `Checkout/Show`. |

An error in the first render of the first page has no user and no transaction.

## vue-router

vue-router catches the errors of a navigation, for example a lazy page that does not load. To send them, give the router to the plugin:

```js
const router = createRouter({ history: createWebHistory(), routes })

app.use(router)
app.use(createMothtrap({ url: 'https://errors.example.com', key: 'mtp_...', router }))
app.mount('#app')
```

The transaction is then the path template of the page, for example `/orders/:id`. A redirect or a navigation that a guard stops makes no event. With Inertia, use the Inertia helper and not this option.

If your own `router.onError` handler logs the error, the console shows it two times. To prevent this, set `logErrors: false`.

## Options

`createMothtrap` takes each option of [`@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser#options), and these three:

| Option | Default | Effect |
|---|---|---|
| `attachProps` | `false` | Sends the props of the component that has the error. |
| `logErrors` | `true` | Logs the errors to the console when the app had no `errorHandler`. |
| `router` | none | The router of vue-router. |

CAUTION: Do not set `attachProps` to `true` if the props can have personal data. The SDK filters them by name only, for example `password`. With Inertia, the props often have the email, the phone number and the address of the user.

If your app has its own `app.config.errorHandler`, set it before `app.use`. The plugin sends the error, then calls your handler.

The package also exports the other functions of `@mothtrap/browser`, for example `captureMessage`, `addBreadcrumb`, `setUser`, `setTag` and `flush`:

```js
import { captureException } from '@mothtrap/vue'
```

The README of `@mothtrap/browser` also has:

- [What to report](https://github.com/amedina068/mothtrap-js/tree/main/browser#choose-what-to-report) and [privacy](https://github.com/amedina068/mothtrap-js/tree/main/browser#privacy)
- [Source maps](https://github.com/amedina068/mothtrap-js/tree/main/browser#source-maps)
- [The Content Security Policy](https://github.com/amedina068/mothtrap-js/tree/main/browser#content-security-policy)

## When Mothtrap is down

The page does not wait for Mothtrap. After a failed send and its retries, the SDK drops the events and sends nothing for 60 seconds. See [When Mothtrap is down](https://github.com/amedina068/mothtrap-js/tree/main/browser#when-mothtrap-is-down).

## Troubleshooting

The SDK logs its problems to the console with the prefix `[mothtrap]`. The [table of `@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser#troubleshooting) has the fix for each code.

If a component error makes no event:

1. Make sure that `app.use(createMothtrap(...))` comes before `app.mount`.
2. Make sure that no later code replaces `app.config.errorHandler`.

## Support

| SDK | Vue | Protocol | Oldest Mothtrap server |
|---|---|---|---|
| 0.4 to 0.7 | 3.3 and later | 1.3 | v0.4.0. The allowed origins of a key need v0.6.0. |
| 0.3 | 3.3 and later | 1.1 | v0.4.0. The allowed origins of a key need v0.6.0. |
| 0.2 | 3.3 and later | 1.1 | v0.4.0 |

The package also works with vue-router 4 and 5, with Inertia (`@inertiajs/vue3`) 1, 2 and 3, and with SSR. On a server, the plugin does nothing.

[Changelog](https://github.com/amedina068/mothtrap-js/blob/main/vue/CHANGELOG.md)

## License

MIT
