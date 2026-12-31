# @mothtrap/vue

The Vue 3 SDK of [Mothtrap](https://mothtrap.amedina.me), a self-hosted error tracker. It sends the errors of Vue components, and all the other errors of the page, to your Mothtrap server.

[npm](https://www.npmjs.com/package/@mothtrap/vue) · [Mothtrap server](https://github.com/amedina068/mothtrap) · [Website](https://mothtrap.amedina.me) · [CLI](https://github.com/amedina068/mothtrap-cli) · [Protocol](https://github.com/amedina068/mothtrap-protocol) · Other SDKs: [Browser](https://github.com/amedina068/mothtrap-js/tree/main/browser), [React](https://github.com/amedina068/mothtrap-js/tree/main/react), [Node.js](https://github.com/amedina068/mothtrap-js/tree/main/node), [PHP](https://github.com/amedina068/mothtrap-php), [Laravel](https://github.com/amedina068/mothtrap-laravel), [Python](https://github.com/amedina068/mothtrap-python), [Rust](https://github.com/amedina068/mothtrap-rust), [Go](https://github.com/amedina068/mothtrap-go)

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

## Identify the user

Call `setUser` when you know the user, and again after a sign-in or a sign-out:

```js
import { watch } from 'vue'
import { setUser } from '@mothtrap/vue'

// auth is the store of your app.
watch(
  () => auth.user,
  (user) => setUser(user ? { id: user.id, username: user.username } : null),
  { immediate: true },
)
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

2. Change `resources/js/app.js`. Call `init` before `createInertiaApp`, and add the plugin with no options in `setup`:

   ```js
   import { createInertiaApp, router } from '@inertiajs/vue3'
   import { createApp, h } from 'vue'
   import { createMothtrap, init } from '@mothtrap/vue'
   import { instrumentInertia } from '@mothtrap/vue/inertia'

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
     resolve: (name) => import.meta.glob('./pages/**/*.vue', { eager: true })[`./pages/${name}.vue`],
     setup({ el, App, props, plugin }) {
       createApp({ render: () => h(App, props) })
         .use(plugin)
         .use(createMothtrap())
         .mount(el)
     },
   })
   ```

With this order, the SDK also sends an error that occurs before `setup`, for example a page that does not load. `createMothtrap()` uses the client of `init`, with its user and its breadcrumbs.

CAUTION: Do not return `page.props.auth.user` as it is. Then each field that the server put in the props goes out, for example the email and the phone number.

The SSR entry (`resources/js/ssr.js`) needs no change.

`instrumentInertia` adds a breadcrumb for each visit and each failed visit. It returns a function that removes its listeners.

| Option | Default | Effect |
|---|---|---|
| `user` | none | `(page) => user \| null`. Sets the user of each page. |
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

`createMothtrap` takes each option of [`@mothtrap/browser`](https://github.com/amedina068/mothtrap-js/tree/main/browser#options), and the three options of this table. If your code called `init` before, give only these three. Then the plugin uses the running client. With a `url` or a `key`, it starts a new client, which has no user and no breadcrumbs.

| Option | Default | Effect |
|---|---|---|
| `attachProps` | `false` | Sends the props of the component that has the error. |
| `logErrors` | `true` | Logs the errors to the console when the app had no `errorHandler`. |
| `router` | none | The router of vue-router. |

CAUTION: Do not set `attachProps` to `true` if the props can have personal data. The SDK filters them by name only, for example `password`. With Inertia, the props often have the email, the phone number and the address of the user.

If your app has its own `app.config.errorHandler`, set it before `app.use`. The plugin sends the error, then calls your handler.

The package also exports the other functions of `@mothtrap/browser`, for example `init`, `captureMessage`, `addBreadcrumb`, `setUser`, `setTag` and `flush`:

```js
import { captureException } from '@mothtrap/vue'
```

The README of `@mothtrap/browser` also has:

- [What to report](https://github.com/amedina068/mothtrap-js/tree/main/browser#choose-what-to-report) and [privacy](https://github.com/amedina068/mothtrap-js/tree/main/browser#privacy)
- [Source maps with Vite](https://github.com/amedina068/mothtrap-js/tree/main/vite#readme)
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
| 0.9 | 3.3 and later | 1.4 | v0.4.0. The allowed origins of a key need v0.6.0, and the debug ids need v0.12.0. |
| 0.4 to 0.8 | 3.3 and later | 1.3 | v0.4.0. The allowed origins of a key need v0.6.0. |
| 0.3 | 3.3 and later | 1.1 | v0.4.0. The allowed origins of a key need v0.6.0. |
| 0.2 | 3.3 and later | 1.1 | v0.4.0 |

The package also works with vue-router 4 and 5, with Inertia (`@inertiajs/vue3`) 1, 2 and 3, and with SSR. On a server, the plugin does nothing.

[Changelog](https://github.com/amedina068/mothtrap-js/blob/main/vue/CHANGELOG.md)

## License

MIT
