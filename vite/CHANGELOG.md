# Changelog

All notable changes to `@mothtrap/vite` are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The package uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.9.1] - 2026-12-28

### Fixed

- On Windows, the upload of a large map on a slow connection no longer stops after 30 seconds. The plugin did not see the progress of the upload.
- If another program uses a source map for a short time, the plugin tries again to delete it. This occurs mostly on Windows.

## [0.9.0] - 2026-12-26

### Added

- The first version of the plugin. It uploads the source maps of `vite build` to Mothtrap v0.12.0 or later, with no release and no second command.
