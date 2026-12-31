# mothtrap-js

The JavaScript SDKs of [Mothtrap](https://mothtrap.amedina.me), a self-hosted error tracker. They send errors, messages and breadcrumbs to your Mothtrap server.

[Mothtrap server](https://github.com/amedina068/mothtrap) · [Website](https://mothtrap.amedina.me) · [CLI](https://github.com/amedina068/mothtrap-cli) · [Protocol](https://github.com/amedina068/mothtrap-protocol) · Other SDKs: [PHP](https://github.com/amedina068/mothtrap-php), [Laravel](https://github.com/amedina068/mothtrap-laravel), [Python](https://github.com/amedina068/mothtrap-python), [Rust](https://github.com/amedina068/mothtrap-rust), [Go](https://github.com/amedina068/mothtrap-go)

## Choose your package

| Your app | Package | README |
|---|---|---|
| A web page | [`@mothtrap/browser`](https://www.npmjs.com/package/@mothtrap/browser) | [browser](browser#readme) |
| Vue 3, with or without Inertia | [`@mothtrap/vue`](https://www.npmjs.com/package/@mothtrap/vue) | [vue](vue#readme) |
| React 18 or 19, Next.js, with or without Inertia | [`@mothtrap/react`](https://www.npmjs.com/package/@mothtrap/react) | [react](react#readme) |
| Node.js 18 or later | [`@mothtrap/node`](https://www.npmjs.com/package/@mothtrap/node) | [node](node#readme) |
| Source maps of a Vite build | [`@mothtrap/vite`](https://www.npmjs.com/package/@mothtrap/vite) | [vite](vite#readme) |

Each README has the setup, the options, the privacy defaults and the troubleshooting table.

A web page uses the browser key (`mtp_...`), which is public. A Node app uses the server key (`mts_...`), which is a secret.

## More

- [Source maps](docs/source-maps.md)
- [Development](docs/CONTRIBUTING.md) and [releases](docs/RELEASING.md)
- [The ingest protocol](https://github.com/amedina068/mothtrap-protocol)

## License

MIT. See [LICENSE](LICENSE).
