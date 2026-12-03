# Proposal

## Why

`hactl` is only distributed as release binaries. Anyone who already has Node should be able to install it from npm, under the name `hactl`.

## What Changes

- Each release is also published to the npm registry as `hactl`, containing the bundled CLI. It needs Node 26 or later.
- The release workflow publishes with npm trusted publishing, so no npm token is stored.
- The `not_a_binary` hint and `hactl upgrade --help` say how to update an npm install.

Out of scope: shipping the standalone binaries through npm, supporting older Node versions, and a license.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `releases`: each release is also published to npm.
- `upgrade`: an npm install is told to update with npm.

## Impact

- `package.json` loses `private` and gains `bin`, `files` and `repository`. The runtime dependencies become dev dependencies, since they are bundled.
- `.github/workflows/release.yml` gains a publish job.
- The maintainer has to publish the first version by hand and register the workflow as a trusted publisher, because npm only allows that for a package that exists.
