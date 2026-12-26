# Contributing

You need Node 22.12 or later with npm, and git.

```sh
git clone https://github.com/amedina068/mothtrap-js.git
cd mothtrap-js
npm ci
npm run protocol
```

`npm run protocol` clones the [mothtrap-protocol](https://github.com/amedina068/mothtrap-protocol) tag of `.protocol-ref` into `.mothtrap-protocol/`. The tests use its JSON Schema and its reference server. To use a local checkout, replace `.mothtrap-protocol` with a symbolic link to it.

The packages are npm workspaces with one version. The private workspace `core` has the code that `browser` and `node` share. Their builds bundle it, so it is not on npm.

| Check | Command |
|---|---|
| Format and lint | `npm run lint` |
| Types | `npm run typecheck` |
| Build | `npm run build` |
| Size limits, after the build | `npm run size` |
| Package checks | `npm run check:package` |
| Versions and changelogs | `npm run check:versions` |
| Tests | `npm test` |
| Contract suite | `npm run contract` |

The `browser`, `vue` and `react` drivers of the contract suite need Chromium. Run `npx playwright install chromium`, or set `PW_EXECUTABLE_PATH` to a local Chromium or Chrome.

The tests of `@mothtrap/vite` make real builds with Vite 5, 6, 7 and 8, and send the maps to a server on this computer.

The tests of `@mothtrap/react` run on React 19 and React 18. React 18 is a devDependency of the root package.

[RELEASING.md](RELEASING.md) has the release steps.
