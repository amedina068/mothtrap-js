# Source maps

For a Vite app, use the plugin [`@mothtrap/vite`](../vite#readme). [Source maps](../browser#source-maps) in the README of `@mothtrap/browser` has the steps for the Mothtrap CLI. For a Node app that Vite does not build, use [`--enable-source-maps`](../node#source-maps).

The server applies a map only to the events that come after the upload.

## The token

Mothtrap v0.6 has no page for the API tokens. On that version, run this command on the server:

```sh
mothtrap token:create --name=ci --abilities=releases:write --user=<your email>
```

## Upload with curl

If you cannot install the CLI, use this script after the build. Replace `1` with the id of the project:

```sh
cd dist/assets
find . -name '*.js.map' | sed 's|^\./||' | while read -r map; do
  curl -sS --fail-with-body -X POST "$MOTHTRAP_URL/api/v1/projects/1/source-maps" \
    -H "Authorization: Bearer $MOTHTRAP_TOKEN" \
    -F "release=$RELEASE" \
    -F "url_prefix=~/assets/${map%"${map##*/}"}" \
    -F "files[]=@\"$map\"" || exit 1
done && find . -name '*.map' -delete
```

## Next.js

Use the [Mothtrap CLI](https://github.com/amedina068/mothtrap-cli#source-maps) 0.3.0 or later. It finds the `.next` folder and gives each map the name of its script, also for a build with Turbopack.

1. Make a [token](../browser#source-maps) and put it in `MOTHTRAP_TOKEN`.
2. Turn on the maps of the browser files:

   ```js
   // next.config.mjs
   export default { productionBrowserSourceMaps: true }
   ```

3. Give the same release to the SDK and to the CLI. Build, then upload the maps and delete them:

   ```sh
   export NEXT_PUBLIC_MOTHTRAP_RELEASE="$(git rev-parse HEAD)"
   npx next build
   mothtrap sourcemaps upload --delete-after
   ```

   In the browser code, give this value to the SDK: `release: process.env.NEXT_PUBLIC_MOTHTRAP_RELEASE`.

4. Deploy. The maps are not in the deploy, so your source is not public.

The CLI reads `basePath` and `assetPrefix` from the config of the build. To see the names of the maps before the upload, add `--dry-run`.
