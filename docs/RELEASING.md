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
   4. `publish` runs `npm publish --provenance`. It runs only when the repository variable `NPM_PUBLISH_READY` is `true`. If the release has a new package, this job fails. Do the steps of [The first publish of a new package](#the-first-publish-of-a-new-package).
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

The repo has no npm token: the publish job gets a short-lived token through OIDC. To add a package, or to repair the setup, use these values:

- Trusted publisher of each package on npm: GitHub Actions, user `amedina068`, repository `mothtrap-js`, workflow `release.yml`, environment `npm`.
- Repository variable `NPM_PUBLISH_READY`: `true`. With another value, a tag runs the checks and publishes nothing.

### The first publish of a new package

npm does not accept a trusted publisher for a package that does not exist. Thus the `publish` job cannot publish the first version, and npm answers `404`. An owner of the npm scope `@mothtrap` publishes this version by hand.

Before the release, make sure that the new package is the last one in the `publish` job. The job stops at the first error, so the packages after it do not go to npm.

1. Wait until the `publish` job fails at the new package. Make sure that the other packages are on npm.
2. Download the tarballs of the release run. GitHub keeps them for 7 days.

   ```sh
   gh run download <run-id> --repo amedina068/mothtrap-js --name npm-packages --dir packages
   ```

3. Log in to npm and publish the tarball of the new package. The path must start with `./`.

   ```sh
   npm login
   npm publish ./packages/mothtrap-<package>-X.Y.Z.tgz --access public
   ```

4. On npm, open the settings of the package and add the trusted publisher with the values above.

If the version has a suffix, add `--tag next` to `npm publish`.

The `publish` job of this release stays red, which is expected. The version that you publish by hand has no provenance. The next release publishes the package through the job.

### Protections

These protections are possible in the GitHub repo settings, and they are off today:

- A required reviewer for the environment `npm`.
- A rule that lets only `v*` tags use the environment `npm`.
- A tag ruleset that lets only the owner push `v*` tags.
