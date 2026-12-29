# Changelog

All notable changes to `@mothtrap/vue` are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.9.2] - 2026-12-28

### Changed

- Only the version changes. `@mothtrap/vue` depends on `@mothtrap/browser` `0.9.2`.

## [0.9.1] - 2026-12-28

### Changed

- Only the version changes. `@mothtrap/vue` depends on `@mothtrap/browser` `0.9.1`.

## [0.9.0] - 2026-12-26

### Added

- The changes of `@mothtrap/browser`: the SDK sends the debug ids of the JavaScript files in the stack. With the plugin `@mothtrap/vite` and Mothtrap v0.12.0 or later, you see your source with no release. With no debug id in the build, the events do not change.

## [0.8.0] - 2026-12-24

### Changed

- CAUTION: Each field that your code gives to `setUser()` now goes out, for example `email`, `name` and `phone`. No option is necessary. Before you upgrade, read each call of `setUser()` in your code, and the changelog of `@mothtrap/browser`.
- CAUTION: The function `user` of `instrumentInertia` decides which fields go out. If it returns `page.props.auth.user`, each field of this object now goes out, except the credentials. Return only the fields that you want, for example `{ id, username }`.
- The events now have the IP address of the client by default. To turn it off, set `sendUserIp: false`.
- `instrumentInertia` keeps a user with no `id`. Before, it removed this user.

### Added

- `init(options)` of this package starts the SDK before the Vue app. Then `app.use(createMothtrap())` with no options uses this client, with its user and its breadcrumbs. Before, `createMothtrap` always started a new client, and the early user and breadcrumbs were lost.

### Fixed

- The Inertia example of the README calls `init` before `createInertiaApp`. With the example of the versions before, the errors before `setup` were lost. Change your `app.js` as the README shows.
- If the function `user` of `instrumentInertia` throws, the events have no user. Before, they had the user of the page before.

## [0.7.1] - 2026-12-24

### Fixed

- The corrections of `@mothtrap/browser`. Read its changelog.

## [0.7.0] - 2026-12-24

### Changed

- The changes of `@mothtrap/browser`. The most important one: the SDK drops the usual noise by default (`ResizeObserver loop`, `Script error.` with no file, and errors with all their URLs in a browser extension). To send these errors as before, set `defaultIgnores: false`. Read its changelog.

## [0.6.0] - 2026-12-24

### Added

- The option `router` sends the errors of vue-router: a lazy page that does not load, and a guard that throws. vue-router catches these errors, so the SDK did not see them before. The option also sets the transaction to the path template of the page, for example `/orders/:id`.
- The README tells how to upload source maps.

### Changed

- The changes of `@mothtrap/browser`: `maxEventsPerPage` is a limit for one hour, the events have no frame of the SDK, and `scrub` filters more keys. If `beforeSend` or `beforeBreadcrumb` returns a promise, the value is lost. Read its changelog.

### Fixed

- In Safari 15.2 and 15.3, the SDK sent no extra, no contexts and no breadcrumb data. This fault is also in 0.5.0. Read the changelog of `@mothtrap/browser`.

## [0.5.0] - 2026-12-23

### Changed

- The changes of `@mothtrap/browser`: a Mothtrap server that is down or slow does not affect the page. Read its changelog.

### Fixed

- `attachProps` does not make the component depend on its props.
- `createMothtrap()` with no options logs one error. Before, it threw into the app.

## [0.4.1] - 2026-12-23

### Changed

- The first version that `release.yml` publishes to npm with trusted publishing (OIDC) and provenance. The code does not change.
- `@mothtrap/vue` depends on `@mothtrap/browser` `0.4.1`.

## [0.4.0] - 2026-12-21

### Added

- The package uses the next `@mothtrap/browser`. It speaks protocol 1.3: an event holds the cause of an error and the members of an `AggregateError` as a tree of linked errors.

## [0.3.0] - 2026-12-18

### Changed

- The package uses `@mothtrap/browser` 0.3.0. The SDK turns off for the page when Mothtrap v0.6 or later answers `403 origin_not_allowed`. The browser key then has a list of allowed origins, and the origin of the page is not in it. The SDK logs one error and does not retry.

## [0.2.0] - 2026-12-17

### Changed

- rustybar is now Mothtrap. The package `@rustybar/vue` is now `@mothtrap/vue`, and it uses `@mothtrap/browser` 0.2.0. Version 0.1.0 was never on npm, so no published package changes its name.
- The plugin function `createRustybar` is now `createMothtrap`. The import path of the Inertia helper is now `@mothtrap/vue/inertia`.
- The SDK name in each batch is now `mothtrap.javascript.vue`, with the packages `npm:@mothtrap/vue` and `npm:@mothtrap/browser`.
- The README uses the Vite variables `VITE_MOTHTRAP_URL`, `VITE_MOTHTRAP_BROWSER_KEY` and `VITE_MOTHTRAP_RELEASE`. If your `.env` has `VITE_RUSTYBAR_URL`, `VITE_RUSTYBAR_BROWSER_KEY` or `VITE_RUSTYBAR_RELEASE`, replace each one with the new name. Then change the names in the `createMothtrap` call. Vite reads these variables at build time, so the SDK has no fallback for the old names.

## [0.1.0] - 2026-12-17

### Added

- `createRustybar(options)`: a Vue 3 plugin that starts `@rustybar/browser` and sets `app.config.errorHandler`. It keeps and calls the previous handler.
- `contexts.framework` with the Vue version, the component name, the lifecycle hook and the parent components. The props only with `attachProps`.
- `instrumentInertia(router, options)` in `@rustybar/vue/inertia`: navigation breadcrumbs, the transaction from the page component, the user from the page props, and error breadcrumbs for failed visits. It works with Inertia 1, 2 and 3.
- SSR safety: no access to `window` at import, and no install on the server.
- The re-export of the `@rustybar/browser` API.
- The README names the SDK `rustybar.javascript.vue` and the packages and the integration that it sends.

### Security

- The message of the `inertia.exception` breadcrumb has no query string, no fragment and no user info in its URLs. They can hold tokens.
- The README warns that `attachProps: true` sends personal data in props, because the scrub filters keys by name only.
