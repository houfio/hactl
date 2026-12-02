# Design

## Context

`npm run build` already bundles the CLI and its dependencies into `dist/cli.js`, with a shebang. Releases are made by release-please, and a second job builds the binaries.

## Decisions

### Publish the bundle, not the binaries

The package is `dist/cli.js` plus npm's default files, with no dependencies and `engines.node >=26`. The alternative, one package per platform holding a binary, would drop the Node requirement but adds three packages of about 100 MB each to publish and keep in step. `install.sh` already serves machines without Node.

### Trusted publishing from the release workflow

A `publish` job runs after `build`, so a release whose binary fails the smoke test is not published. It has only `contents: read` and `id-token: write`, restores no cache, and gets provenance automatically. A stored `NPM_TOKEN` was rejected: it is a long-lived secret.

The trusted publisher must allow `npm publish`, not only staged publishing, so merging the release PR stays the one manual step.

### Build on publish

A `prepublishOnly` script runs the build, so a publish by hand cannot ship a stale or missing bundle.

## Risks / Trade-offs

- [A published version cannot be replaced] → Publishing comes after the smoke test. A bad version is deprecated and fixed forward.
- [npm only warns about `engines` by default, so installing on an older Node succeeds] → The README states the requirement.
