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

Do not use the Mothtrap CLI for Next.js. With Turbopack, a map does not have the name of its script, and the server finds a map by that name. The script below gives each map the name of its script.

1. Make a [token](../browser#source-maps) and put it in `MOTHTRAP_TOKEN`.
2. Turn on the maps of the browser files:

   ```js
   // next.config.mjs
   export default { productionBrowserSourceMaps: true }
   ```

3. Build, upload the maps and delete them. Replace `1` with the id of the project:

   ```sh
   set -e
   export RELEASE="$(git rev-parse HEAD)"
   export MOTHTRAP_URL=https://errors.example.com
   NEXT_PUBLIC_RELEASE="$RELEASE" npx next build
   cd .next/static/chunks
   grep -rl '^//# sourceMappingURL=' --include='*.js' . | sed 's|^\./||' | while read -r script; do
     name="${script##*/}"
     folder="${script%"$name"}"
     map="$(sed -n 's|^//# sourceMappingURL=||p' "$script" | tail -n 1)"
     # The browser asks for app/orders/%5Bid%5D, not for app/orders/[id].
     path="$(printf %s "$folder" | sed 's/\[/%5B/g; s/\]/%5D/g; s/@/%40/g')"
     curl -sS --fail-with-body -X POST "$MOTHTRAP_URL/api/v1/projects/1/source-maps" \
       -H "Authorization: Bearer $MOTHTRAP_TOKEN" \
       -F "release=$RELEASE" \
       -F "url_prefix=~/_next/static/chunks/$path" \
       -F "files[]=@\"$folder$map\";filename=$name.map" || exit 1
   done
   cd -
   find .next/static -name '*.map' -delete
   ```

4. Deploy. The maps are not in the deploy, so your source is not public.

If you use `basePath` or `assetPrefix`, put its path before `/_next` in `url_prefix`.
