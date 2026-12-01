# Proposal

## Why

`hactl` can only be run from a source checkout with Node installed, and it has no version number anyone can rely on. People and agents should be able to download a single binary for their machine, know which version they have, and see what changed between versions. Releasing should take one deliberate step, not a manual checklist, and has to keep CI time low, since it runs on GitHub's free hosted runners.

## What Changes

- **Versioned releases** driven by release-please. Every push to `main` updates one open release PR that bumps the version in `package.json` and adds the new commits to `CHANGELOG.md`, grouped by their Conventional Commit type. Merging that PR tags `vX.Y.Z` and creates a GitHub release. A daily run at midnight UTC merges the release PR if one is open, so releases happen without a manual step. Merging by hand still works. Before 1.0, a `feat:` bumps the minor version, not the major.
- **Standalone binaries** built as Node single executable applications (SEA) for `darwin-arm64`, `linux-x64` and `linux-arm64`, attached to each GitHub release with a `SHA256SUMS` file. They need no Node install.
- **One build job on one Linux runner**, which only runs when a release is created. It bundles the CLI once with esbuild, then injects it into the official Node binary for each target. The macOS binary is ad-hoc signed on Linux.
- **`hactl --version`** prints the version the binary was built from.
- **Install instructions** in the README, including how to clear the macOS quarantine flag on a downloaded binary.

Out of scope: publishing to npm (the package stays `private`), Windows, Intel Macs, Apple notarization, an install script, and running the non-Linux binaries in CI.

## Capabilities

### New Capabilities

- `releases`: how `hactl` is versioned and released: the release PR, the changelog, the GitHub release, the binaries and checksums attached to it, the supported platforms, and `hactl --version`.

### Modified Capabilities

None.

## Impact

- New dev dependency: esbuild. Runtime dependencies are unchanged; they are bundled into the binary.
- New files: a GitHub Actions workflow, release-please config and manifest, a SEA config and a build script, and `CHANGELOG.md` (maintained by release-please).
- `src/app.ts` gains version info. The version comes from `package.json` and is inlined at bundle time.
- `engines` is raised to `>=26`, the current LTS, which also covers `node --build-sea` (Node 25.5 and later).
- CI cost: about one Linux minute per push to `main` and per daily run, plus a few Linux minutes per release. No macOS runners.
- Main risk: ad-hoc signing a SEA-injected macOS binary from Linux is unproven. The first task is a spike. If it fails, the macOS binary moves to one macOS job.
