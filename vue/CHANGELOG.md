# Changelog

All notable changes to `@rustybar/vue` are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package uses [Semantic Versioning](https://semver.org/).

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
