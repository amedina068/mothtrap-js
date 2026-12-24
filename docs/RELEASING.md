# Releasing mothtrap-js

`release.yml` publishes `@mothtrap/browser`, `@mothtrap/vue`, `@mothtrap/react` and `@mothtrap/node` to npm from a tag `vX.Y.Z` on `main`. The one-time setup is done. The four packages are on npm, and each package has a trusted publisher. If `NPM_PUBLISH_READY` is not `true`, a tag runs the checks and publishes nothing.

## One-time setup (the owner)

1. On [npmjs.com](https://www.npmjs.com), create the organization `mothtrap`. The owner decided on the scope `@mothtrap` on 2026-12-17.
2. For each package (`@mothtrap/browser`, `@mothtrap/vue`, `@mothtrap/react` and `@mothtrap/node`), add a trusted publisher in the package settings:
   - Provider: GitHub Actions.
   - Organization or user: `amedina068`.
   - Repository: `mothtrap-js` (the full name is `amedina068/mothtrap-js`).
   - Workflow filename: `release.yml`.
   - Environment name: `npm`.

   npm can require that the package exists before you add a trusted publisher. If it does, publish the first version one time by hand from the tarballs of a release run. Then add the trusted publisher.
3. In the GitHub repo settings, open "Environments" and create the environment `npm`:
   - Add the owner as a required reviewer.
   - Under "Deployment branches and tags", allow only tags that match `v*`.
4. In the GitHub repo settings, open "Secrets and variables", then "Actions", then "Variables". Add the repository variable `NPM_PUBLISH_READY` with the value `true`.
5. Optional: add a tag ruleset in the GitHub repo settings. Let only the owner create, change or delete tags that match `v*`.

The repo has no npm token. The publish job gets a short-lived token through OIDC, and npm adds provenance to each version.

## Versions and tags

- All the packages release together with one version. The tag is `vX.Y.Z`, for example `v0.2.0`.
- A new package gets the version of the other packages. Its CHANGELOG has only `## [Unreleased]` until the next release. `@mothtrap/react` and `@mothtrap/node` have the version `0.3.0` in their files, but they were not in the release `0.3.0`. Their first release is the next version.
- The workspace `core` (`@mothtrap/core`) is private. It has the code that `@mothtrap/browser` and `@mothtrap/node` share. Their builds bundle it, so it is never on npm, it needs no trusted publisher, and its version stays `0.0.0`.
- A version with a suffix, for example `v0.2.0-beta.1`, gets the npm dist-tag `next`. Every other version gets `latest`.
- `1.0.0` comes after two owner apps ran the SDKs in production for two weeks (`PLAN.md`, section 4).

## Make a release

1. Make sure that `main` is green: CI and Contract.
2. In a pull request, change the version in each place:
   - `browser/package.json` and `browser/src/version.ts`
   - `vue/package.json`, `vue/src/version.ts`, and the dependency of `@mothtrap/vue` on `@mothtrap/browser`
   - `react/package.json`, `react/src/version.ts`, and the dependency of `@mothtrap/react` on `@mothtrap/browser`
   - `node/package.json` and `node/src/version.ts`
   - the support table of each package README, if the release starts a new `0.x` line
3. Run `npm install` to update `package-lock.json`.
4. In the same pull request, move the `Unreleased` entries of each CHANGELOG to a new section `## [x.y.z] - YYYY-MM-DD`.
5. Run `node scripts/check-versions.mjs x.y.z`.
6. Merge the pull request.
7. Tag the merge commit on `main` and push the tag:

   ```sh
   git tag v0.2.0
   git push origin v0.2.0
   ```

8. `release.yml` runs these jobs:
   1. `version` validates the tag name, makes sure that the tag is on `main`, and makes sure that each package has the version of the tag.
   2. `ci` and `contract` run all the checks, the tests and the contract suite.
   3. `build` installs the dependencies with `--ignore-scripts`, builds and packs the four packages, and uploads the tarballs. It has read permission only.
   4. `publish` waits for the approval of the `npm` environment. Then it downloads the tarballs and runs `npm publish --provenance`. It runs only when `NPM_PUBLISH_READY` is `true`.
9. Make a GitHub release for the tag. Copy the CHANGELOG sections into it.
10. Add the SRI hash of the IIFE build to the GitHub release. The `<script>` snippet of the browser README tells users to get it there. Download the tarballs of the `build` job, then run these commands. The example is for `0.2.0`:

    ```sh
    tar -xzf mothtrap-browser-0.2.0.tgz package/dist/mothtrap.iife.js
    openssl dgst -sha384 -binary package/dist/mothtrap.iife.js | openssl base64 -A
    ```

    The `<script>` snippet loads `https://unpkg.com/@mothtrap/browser@0.2.0/dist/mothtrap.iife.js`. After the publish to npm, get that file and make sure that it has the same hash.

## The protocol tag

`.protocol-ref` pins a tag of [mothtrap-protocol](https://github.com/amedina068/mothtrap-protocol). To use a new protocol tag, change `.protocol-ref` in a pull request. CI then runs the tests and the contract suite against the new tag.
