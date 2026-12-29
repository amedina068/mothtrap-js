# @mothtrap/vite

The [Mothtrap](https://mothtrap.amedina.me) plugin for Vite. After `vite build`, your errors show the original file and line. You need no release and no second command.

[npm](https://www.npmjs.com/package/@mothtrap/vite) · [Mothtrap server](https://github.com/amedina068/mothtrap) · [Website](https://mothtrap.amedina.me) · [CLI](https://github.com/amedina068/mothtrap-cli) · [Protocol](https://github.com/amedina068/mothtrap-protocol) · SDKs: [Browser](https://github.com/amedina068/mothtrap-js/tree/main/browser), [Vue](https://github.com/amedina068/mothtrap-js/tree/main/vue), [React](https://github.com/amedina068/mothtrap-js/tree/main/react), [Node.js](https://github.com/amedina068/mothtrap-js/tree/main/node), [PHP](https://github.com/amedina068/mothtrap-php), [Laravel](https://github.com/amedina068/mothtrap-laravel), [Python](https://github.com/amedina068/mothtrap-python)

It works with Vite 5, 6, 7 and 8, in client and server builds, and with the Laravel plugin. Mothtrap must be v0.12.0 or later.

## Install

```sh
npm install --save-dev @mothtrap/vite
npx @mothtrap/cli auth login --url https://errors.example.com
```

```js
// vite.config.js
import mothtrap from "@mothtrap/vite";
import vue from "@vitejs/plugin-vue";

export default {
  plugins: [vue(), mothtrap()],
};
```

Your app needs `@mothtrap/browser`, `@mothtrap/vue`, `@mothtrap/react` or `@mothtrap/node`, version 0.9 or later.

Now build your app:

```sh
npm run build
```

```
[mothtrap] The source maps are on https://errors.example.com (124 new, 0 unchanged).
```

A new map is in use after at most 30 seconds. The maps change only the events that come after the upload.

## The project

If your login sees only one project, the plugin uses it. If not, put the project in `.mothtrap.json`, in the folder of the app or in a parent folder:

```json
{ "project": "shop" }
```

## CI

In CI, set these values in the env of the build:

| Value | Use |
|---|---|
| `MOTHTRAP_URL` | The URL of your Mothtrap server. |
| `MOTHTRAP_TOKEN` | An API token with the ability `releases:write`. Make it in **Account**, then **API tokens**. |
| `MOTHTRAP_PROJECT` | The id or the slug of the project. It is necessary only if `.mothtrap.json` does not have it. |

The plugin also reads these values from the `.env` files of the app. The options `url`, `token` and `project` of `mothtrap()` come before them.

A URL in `.mothtrap.json` gets your token only if it is also the URL of your login, because a pull request can change that file.

## What the build does

- Each JavaScript file gets a debug id. The SDK sends the ids of the files in the stack, and the server finds the maps with them. A release is not necessary.
- The plugin uploads only the maps that the server does not have.
- No map stays in your output, so your source is not public. The plugin also removes the maps of this build that another plugin writes there. If a map of another tool stays, the build shows its name. If you set `build.sourcemap`, your maps stay.
- The plugin deletes nothing outside your output. If a new map is in `publicDir` or in a folder between the app and the output, for example `public` for `public/build`, the build shows its path. The plugin does not look in the other folders in them.
- `vite-plugin-pwa` writes no map for the service worker, also when its `outDir` is `public` in a Laravel app. You do not set an option for this.
- The same source gives the same files, with a login and with no login.
- Your token goes only to your server. The token of your login goes only to the server of that login.
- An upload that fails does not stop the build. You see one line with the reason. The upload stops after 5 minutes, after 30 seconds with no progress, or after 5 seconds with no first answer.
- `vite dev`, `vite build --watch` and the library mode do not change.

Two builds can have the same code and different lines in the source, for example after a change in a comment. Then the newest map is in use for both.

`vite-plugin-pwa` with the option `closeBundleOrder: "post"` writes its files after this plugin. If you also set `sourcemap: true` in `workbox` or `injectManifest`, its maps stay, and the build does not show them.

## If the maps are not on Mothtrap

The build shows one line that starts with `[mothtrap]`. It tells you what to do.

| Line | Fix |
|---|---|
| `There is no login.` | Run the command in the line. In CI, set `MOTHTRAP_URL` and `MOTHTRAP_TOKEN`. |
| `Your login is for ..., and this app uses ...` | Run the command in the line. |
| `.mothtrap.json has the URL ...` | Set `MOTHTRAP_URL` in the env. |
| `Your login sees no project "..."` | Correct the project in `.mothtrap.json` or in `MOTHTRAP_PROJECT`. |
| `3 of 124 source maps are not on Mothtrap.` | The line has the name of the first map, and the reason. The other maps are on the server. |
| `The Mothtrap server is too old.` | Update the server to v0.12.0 or later. |
| `build.sourcemap is false.` | Remove `build.sourcemap` from the config of Vite. |

A tool can add text to the first line or to the end of your files after the build, and the lines stay correct. After other changes, for example with a minifier, the lines are not correct. Run such a tool as a Vite plugin.

## Support

| @mothtrap/vite | Mothtrap server | Vite | Node |
|---|---|---|---|
| 0.9 | v0.12.0 or later | 5, 6, 7, 8 | 18 or later |

## License

MIT. See [LICENSE](LICENSE).
