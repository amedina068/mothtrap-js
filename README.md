# mothtrap-js

Mothtrap (formerly rustybar) is a self-hosted error tracker. This repo has the JavaScript SDKs of [Mothtrap](https://mothtrap.amedina.me). They send errors, messages and breadcrumbs with the Mothtrap ingest protocol v1.

Status: the four packages are on npm. [`docs/RELEASING.md`](docs/RELEASING.md) gives the release steps.

## Packages

| Package | Folder | Purpose |
|---|---|---|
| [`@mothtrap/browser`](https://www.npmjs.com/package/@mothtrap/browser) | [`browser`](browser) | The browser core: global handlers, stack parser, breadcrumbs, transport with no preflight. |
| [`@mothtrap/vue`](https://www.npmjs.com/package/@mothtrap/vue) | [`vue`](vue) | The Vue 3 plugin and the Inertia helper. Safe for Inertia SSR. |
| [`@mothtrap/react`](https://www.npmjs.com/package/@mothtrap/react) | [`react`](react) | The React error boundary, the React 19 root error handlers and the Inertia helper. Safe for Inertia SSR. |
| [`@mothtrap/node`](https://www.npmjs.com/package/@mothtrap/node) | [`node`](node) | The SDK for Node.js 18 and later: process handlers, Node frames with source lines, Express and `node:http` helpers, a scope for each request. |

Each package README has the install steps, all the options, the privacy defaults and the troubleshooting list.

The packages are npm workspaces in one repo. They release together with one version. The private workspace [`core`](core) has the code that `@mothtrap/browser` and `@mothtrap/node` share: the client, the transport, the serializer, the stack parser and the event types. Their builds bundle it, so it is never on npm.

The protocol, the reference server and the contract suite are in [mothtrap-protocol](https://github.com/amedina068/mothtrap-protocol). The PHP SDKs are in [mothtrap-php](https://github.com/amedina068/mothtrap-php) and [mothtrap-laravel](https://github.com/amedina068/mothtrap-laravel).

## Development

You need Node 22.12 or later with npm, and git.

```sh
git clone https://github.com/amedina068/mothtrap-js.git
cd mothtrap-js
npm ci
npm run protocol
```

`npm run protocol` runs `scripts/fetch-protocol.sh`. The script clones the mothtrap-protocol tag of `.protocol-ref` into `.mothtrap-protocol/`. The tests validate each batch against its JSON Schema and send batches to its reference server.

| Check | Command |
|---|---|
| Format and lint (Biome) | `npm run lint` |
| Types | `npm run typecheck` |
| Build | `npm run build` |
| Size budgets (after the build) | `npm run size` |
| Package checks (publint) | `npm run check:package` |
| Versions and CHANGELOGs | `npm run check:versions` |
| Tests | `npm test` |
| Contract suite | `npm run contract` |

The contract suite runs the `browser`, `vue`, `react` and `node` drivers of `contract/drivers/` against the scenarios of the pinned protocol tag. The browser drivers use Playwright with Chromium. Run `npx playwright install chromium`, or set `PW_EXECUTABLE_PATH` to a local Chromium or Chrome. The `node` driver needs no browser.

The tests of `@mothtrap/react` run on React 19 and on React 18. React 19 is a devDependency of `react/`. React 18 is a devDependency of the root package, because npm cannot install two versions of React for one workspace.

To test against a local checkout of mothtrap-protocol, replace `.mothtrap-protocol` with a symbolic link to that checkout.

## License

MIT. See [LICENSE](LICENSE).
