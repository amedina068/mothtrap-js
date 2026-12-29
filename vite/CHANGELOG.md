# Changelog

All notable changes to `@mothtrap/vite` are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Security

- With this plugin, `vite-plugin-pwa` wrote source maps for the service worker. If its `outDir` was not in the `outDir` of Vite, the maps stayed there, and the build did not tell it. This occurs in a Laravel app with `outDir: "public"`, and then each visitor can read the maps. Now `vite-plugin-pwa` writes no map.
- CAUTION: The maps of an earlier build can still be in your `public` folder. Look for `public/sw.js.map` and `public/workbox-*.js.map`, and delete them.

### Fixed

- If another plugin writes a source map in a folder near the output, for example in `public`, this plugin removes the map after the build. It never deletes a map from before the build, but it shows its path if the build wrote its script again.
- If another program locks a source map, the plugin cannot read the map. Before, the map stayed in the output and the build did not tell it. The plugin now tries again after a short time. If it still cannot read the map, the build shows its name.

## [0.9.1] - 2026-12-28

### Fixed

- On Windows, the upload of a large map on a slow connection no longer stops after 30 seconds. The plugin did not see the progress of the upload.
- If another program uses a source map for a short time, the plugin tries again to delete it. This occurs mostly on Windows.

## [0.9.0] - 2026-12-26

### Added

- The first version of the plugin. It uploads the source maps of `vite build` to Mothtrap v0.12.0 or later, with no release and no second command.
