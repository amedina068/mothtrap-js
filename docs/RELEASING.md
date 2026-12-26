# Releasing mothtrap-js

`release.yml` publishes `@mothtrap/browser`, `@mothtrap/vue`, `@mothtrap/react`, `@mothtrap/node` and `@mothtrap/vite` to npm from a tag `vX.Y.Z` on `main`. All the packages have one version.

CAUTION: The publish starts when the checks are green. The `npm` environment waits for no approval, and it accepts each branch and tag. Push a tag only when you want the release.

## Make a release

1. Make sure that CI and Contract are green on `main`.
2. In a pull request, change the version in these files:
   - `package.json` of the repo
   - `browser/package.json` and `browser/src/version.ts`
   - `vue/package.json`, `vue/src/version.ts`, and the dependency of `@mothtrap/vue` on `@mothtrap/browser`
   - `react/package.json`, `react/src/version.ts`, and the dependency of `@mothtrap/react` on `@mothtrap/browser`
   - `node/package.json` and `node/src/version.ts`
   - `vite/package.json` and `vite/src/version.ts`
3. Run `npm install` to update `package-lock.json`.
4. In the same pull request, move the `Unreleased` entries of each changelog to a new section `## [x.y.z] - YYYY-MM-DD`.
5. If the release starts a new `0.x` line, update the support table of each package README.
6. Run `node scripts/check-versions.mjs x.y.z`.
7. Merge the pull request.
8. Tag the merge commit on `main` and push the tag:

   ```sh
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

9. Make sure that `release.yml` is green. Its jobs run in this order:
   1. `version` checks the tag and the version of each package.
   2. `ci` and `contract` run all the checks and tests.
   3. `build` packs the five packages.
   4. `publish` runs `npm publish --provenance`. It runs only when the repository variable `NPM_PUBLISH_READY` is `true`.
10. Get the SRI hash of the browser build from npm:

    ```sh
    curl -s https://unpkg.com/@mothtrap/browser@X.Y.Z/dist/mothtrap.iife.js | openssl dgst -sha384 -binary | openssl base64 -A
    ```

11. Make sure that the file in the tarball of the `build` job has the same hash.
12. Make a GitHub release for the tag. Copy the sections of the changelogs and the SRI hash into it.
13. In a pull request, change the version and the hash in the `<script>` example of `browser/README.md`.

A version with a suffix, for example `v0.8.0-beta.1`, gets the npm dist-tag `next`. Each other version gets `latest`.

## The protocol tag

`.protocol-ref` has the tag of [mothtrap-protocol](https://github.com/amedina068/mothtrap-protocol) that the tests use. To use a new tag, change this file in a pull request.

## The npm setup

This setup is complete. The repo has no npm token: the publish job gets a short-lived token through OIDC. To add a package, or to repair the setup, use these values:

- Trusted publisher of each package on npm: GitHub Actions, user `amedina068`, repository `mothtrap-js`, workflow `release.yml`, environment `npm`.
- Repository variable `NPM_PUBLISH_READY`: `true`. With another value, a tag runs the checks and publishes nothing.

If npm does not accept a trusted publisher for a new package, publish its first version by hand from the tarball of a release run. Then add the trusted publisher.

These protections are possible in the GitHub repo settings, and they are off today:

- A required reviewer for the environment `npm`.
- A rule that lets only `v*` tags use the environment `npm`.
- A tag ruleset that lets only the owner push `v*` tags.
