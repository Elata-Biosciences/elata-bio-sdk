# Releasing @elata-biosciences/app-sdk

The package is published from CI with npm trusted publishing and provenance. No npm token is stored in the repository.

## Before the first release

1. On npmjs.com, configure this repository and the `Release app-sdk` workflow as a trusted publisher for the package.
2. Remove `"private": true` from `packages/app-sdk/package.json`.
3. Create a GitHub environment named `npm-release` with required reviewers, and bind the trusted publisher to it.

## Releasing

Run the `Release app-sdk` workflow manually from `main`. It is a dry run by default. The workflow refuses to publish a private package, a version without a prerelease part to `next`, or a version with a prerelease part to `latest`. Uncheck `dry-run` to publish.
