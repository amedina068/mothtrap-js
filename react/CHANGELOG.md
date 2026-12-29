# Changelog

All notable changes to `@mothtrap/react` are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.9.2] - 2026-12-28

### Changed

- Only the version changes. `@mothtrap/react` depends on `@mothtrap/browser` `0.9.2`.

## [0.9.1] - 2026-12-28

### Changed

- Only the version changes. `@mothtrap/react` depends on `@mothtrap/browser` `0.9.1`.

## [0.9.0] - 2026-12-26

### Added

- The changes of `@mothtrap/browser`: the SDK sends the debug ids of the JavaScript files in the stack. With the plugin `@mothtrap/vite` and Mothtrap v0.12.0 or later, you see your source with no release. With no debug id in the build, the events do not change.

## [0.8.0] - 2026-12-24

### Changed

- CAUTION: Each field that your code gives to `setUser()` now goes out, for example `email`, `name` and `phone`. No option is necessary. Before you upgrade, read each call of `setUser()` in your code, and the changelog of `@mothtrap/browser`.
- CAUTION: The function `user` of `instrumentInertia` decides which fields go out. If it returns `page.props.auth.user`, each field of this object now goes out, except the credentials. Return only the fields that you want, for example `{ id, username }`.
- The events now have the IP address of the client by default. To turn it off, set `sendUserIp: false`.
- `instrumentInertia` keeps a user with no `id`. Before, it removed this user.

### Fixed

- If the function `user` of `instrumentInertia` throws, the events have no user. Before, they had the user of the page before.

## [0.7.1] - 2026-12-24

### Fixed

- The `fallback` of `ErrorBoundary` can be a function with hooks, a class, or a component of `memo` or `forwardRef`. Its state stays between renders.
- The types of `reactErrorHandler()` are correct with `exactOptionalPropertyTypes`.
- The corrections of `@mothtrap/browser`. Read its changelog.

## [0.7.0] - 2026-12-24

### Changed

- The changes of `@mothtrap/browser`. The most important one: the SDK drops the usual noise by default (`ResizeObserver loop`, `Script error.` with no file, and errors with all their URLs in a browser extension). To send these errors as before, set `defaultIgnores: false`. Read its changelog.

## [0.6.0] - 2026-12-24

### Added

- The README tells how to use the package with Next.js, and how to upload source maps.

### Changed

- The changes of `@mothtrap/browser`: `maxEventsPerPage` is a limit for one hour, the events have no frame of the SDK, and `scrub` filters more keys. If `beforeSend` or `beforeBreadcrumb` returns a promise, the value is lost. Read its changelog.

### Fixed

- A Next.js server component can import `ErrorBoundary`. The built files start with `"use client"`. Before, the build stopped with "Class extends value undefined is not a constructor or null".
- In Safari 15.2 and 15.3, the SDK sent no extra, no contexts and no breadcrumb data. This fault is also in 0.5.0. Read the changelog of `@mothtrap/browser`.

## [0.5.0] - 2026-12-23

### Changed

- The changes of `@mothtrap/browser`: a Mothtrap server that is down or slow does not affect the page. Read its changelog.
- The README tells that `reactErrorHandler()` stops the `window` `error` event of an uncaught render error.

## [0.4.1] - 2026-12-23

### Changed

- The first version that `release.yml` publishes to npm with trusted publishing (OIDC) and provenance. The code does not change.
- `@mothtrap/react` depends on `@mothtrap/browser` `0.4.1`.

## [0.4.0] - 2026-12-21

### Added

- The first version of `@mothtrap/react`. It releases with `@mothtrap/browser` and `@mothtrap/vue`, with the same version.
- `init(options)`: starts `@mothtrap/browser` with the SDK name `mothtrap.javascript.react`, the packages `npm:@mothtrap/react` and `npm:@mothtrap/browser`, and the integrations `react.error_boundary` and `react.error_handler`.
- `ErrorBoundary`: catches the errors of its children and sends them with `mechanism.type` `react.error_boundary`. The props are `fallback` (a node or a function), `onError`, `onReset`, `tags` and `contexts`.
- `contexts.framework` with the React version, the name of the component that failed and the React component stack (`component_stack`).
- `withErrorBoundary(Component, options)`: wraps a component in an `ErrorBoundary`.
- `reactErrorHandler(options)`: the options `onUncaughtError`, `onCaughtError` and `onRecoverableError` for `createRoot` and `hydrateRoot` of React 19. An error that an `ErrorBoundary` of this package caught goes to Mothtrap one time, from the boundary.
- `instrumentInertia(router, options)` in `@mothtrap/react/inertia`: navigation breadcrumbs, the transaction from the page component, the user from the page props, and error breadcrumbs for failed visits. The code is the same as the helper of `@mothtrap/vue/inertia`.
- SSR safety: no access to `window` at import. On the server, `init` starts nothing and the boundary renders its children.
- The re-export of the `@mothtrap/browser` API.
- Protocol 1.3 from `@mothtrap/browser`: an event holds the cause of an error and the members of an `AggregateError` as a tree of linked errors.
- React 18 and React 19. The tests run on both versions.

### Security

- The message of the `inertia.exception` breadcrumb has no query string, no fragment and no user info in its URLs. They can hold tokens.
- The boundary sends no props and no state of a component.
