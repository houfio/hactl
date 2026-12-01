# Design

## Context

- `hactl` is an ESM TypeScript CLI (`"type": "module"`, top-level `await` in `src/cli.ts`) with two runtime dependencies, `@stricli/core` and `arktype`. `npm run build` runs `tsc` per file into `dist/`, and nothing is bundled.
- It reads no files next to its own script. It only touches `~/.config/hactl`, and it spawns `security` or `secret-tool` for tokens. That fits a SEA, where `require` and `import` only load built-in modules.
- CI runs on GitHub's free hosted runners. CI time should stay low, and macOS runners cost 10× the minutes of Linux ones, which shapes the whole CI design.
- `engines` is `>=26`, the current LTS. `node --build-sea` exists from Node 25.5, so any supported Node can build a binary. SEA is still "Active development" (stability 1.1) in the Node docs.
- Commits on `main` already follow Conventional Commits, and work is committed straight to `main`.

## Goals / Non-Goals

**Goals:**
- Merging the release PR is the only manual step in a release.
- A release costs a few Linux minutes. A normal push costs about one.
- The binary and running from source behave the same, including `--version`.

**Non-Goals:**
- Making binaries reproducible byte for byte.
- Running the macOS or linux-arm64 binaries in CI. Those are checked by hand.
- Startup speed tricks (code cache, snapshots).

## Decisions

### release-please for versions, changelog and releases

release-please (`googleapis/release-please-action`) runs on every push to `main`. It keeps one release PR open and, when that PR merges, tags the commit and creates the GitHub release. Config: `release-type: node` (bumps `package.json`), `bump-minor-pre-major: true`, and the default changelog sections, which leave out `chore:`, `docs:` and the like. The manifest starts at `0.0.0`, so the existing `feat: add context management` makes the first release `0.1.0`.

Alternatives: semantic-release releases on every qualifying push, with no release PR to merge. Changesets needs a changeset file with each change, which doesn't suit committing straight to `main`.

### One workflow, two jobs

`.github/workflows/release.yml`, triggered on push to `main` and daily at midnight UTC (`cron: '0 0 * * *'`):

```
release-please (ubuntu, ~1 min, every push and every day)
   |  schedule only: squash-merge the open PR labelled "autorelease: pending", if any
   |  then release-please: tags and releases a merged release PR, or updates the open one
   |  outputs: release_created, tag_name
   v  if release_created
build (ubuntu, single job)
   bundle -> build-sea x3 -> sign darwin -> smoke test -> SHA256SUMS -> gh release upload
```

Both jobs live in one workflow because a release created with `GITHUB_TOKEN` does not trigger other workflows. An `on: release` workflow would never run, unless it used a personal access token, which is another secret to manage. Permissions: `contents: write` and `pull-requests: write`.

The scheduled merge happens in the same job, just before the release-please step, for the same reason: a merge made with `GITHUB_TOKEN` does not trigger the push workflow. The release-please step that follows sees the merged PR and creates the release in that same run. That also means a scheduled merge never causes a second, duplicate run. The release PR is found by release-please's `autorelease: pending` label, and it is squash-merged so `main` gets one `chore(main): release X.Y.Z` commit. Runs share the `release` concurrency group, so a push and the schedule never race. A day with only `chore:` commits has no release PR, so the run ends without doing anything.

Alternatives: GitHub's auto-merge merges once required checks pass, not on a schedule, and it needs branch protection with checks the release PR doesn't run. A separate scheduled workflow would need a personal access token for its merge to trigger the release.

### Bundle with esbuild, also for `npm run build`

esbuild bundles `src/cli.ts` with its dependencies into one ESM file (`platform: node`, `format: esm`, target Node 26). The SEA uses this file as its `main`. `npm run build` switches from `tsc` emit to the same bundle at `dist/cli.js`, so the built CLI and the binary run the same code. `tsc` stays as `npm run typecheck`, and `tsconfig.build.json` goes away.

Alternative: rolldown. It would work too, but it is younger, and esbuild is one well-known dependency that already handles `.ts` import paths and JSON.

### Version from `package.json`, imported as JSON

`src/app.ts` imports `package.json` with `with { type: 'json' }` and passes its version to stricli's `versionInfo`, which provides `--version`. esbuild inlines it at bundle time. When running `.ts` from source, Node loads it directly. That keeps one version source without a build-time define, and the bump in the release PR flows through on its own. stricli's automatic version check against npm stays off, since the package is not published.

### SEA config

One config template, filled in per target by the build script:

| Field                           | Value              | Why                                                                                                  |
| ------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------- |
| `main`                          | the esbuild bundle | One file; SEA cannot load `node_modules`                                                             |
| `mainFormat`                    | `module`           | The bundle is ESM and uses top-level `await`                                                         |
| `executable`                    | the target's Node  | Cross-builds all targets from one Linux runner                                                       |
| `useCodeCache`, `useSnapshot`   | `false`            | Both must be off for cross-platform builds; `module` also rules out snapshots                        |
| `disableExperimentalSEAWarning` | `true`             | The warning would pollute stderr, which agents parse for error codes                                 |
| `execArgvExtension`             | `none`             | `NODE_OPTIONS` cannot inject `--require` or `--import` into a tool that reads keychain tokens         |

### Cross-build every target on one Linux runner

The build script (`scripts/build-sea.ts`, run with Node's type stripping) reads the exact Node version from `.node-version`. CI's `setup-node` uses the same file. For each target, the script downloads `node-v<version>-<os>-<arch>.tar.xz` from nodejs.org and checks it against `SHASUMS256.txt` for that version. It then extracts `bin/node` and runs `node --build-sea` with `executable` pointed at it. The versions have to match exactly because the SEA blob must come from the same Node version it is injected into. Downloads are cached by version with `actions/cache`.

Alternatives: a native runner per target costs about 20 effective minutes per release because of the macOS multiplier. One macOS job for the macOS binary is the fallback if the signing spike fails (see Risks).

### Targets and asset names

The targets are `darwin-arm64`, `linux-x64` and `linux-arm64`. Intel Macs are dropped. Asset names use Node's own platform and arch names (`process.platform`, `process.arch`, and the names in Node's downloads), so a target is the same string in the build script, the Node download and the asset name, with no mapping.

### Ad-hoc sign the macOS binary on Linux

Injecting the blob invalidates the Node binary's signature, and Apple silicon kills unsigned binaries. After `--build-sea`, the macOS binary is ad-hoc signed with `rcodesign` from the apple-codesign project, which runs on Linux. With no signing key, `rcodesign sign <file>` makes an ad-hoc signature. CI installs apple-codesign 0.29.0 (`x86_64-unknown-linux-musl`) from its GitHub release and checks the published `.sha256`. When the build script runs on a Mac, it uses the system `codesign --sign -` instead, so local builds don't need `rcodesign`. There is no notarization, so downloads from a browser stay quarantined. The README covers clearing that with `xattr`.

### Smoke test and assets

CI runs `hactl-linux-x64` with a temporary `XDG_CONFIG_HOME`. It checks that `--version` prints the version from the release tag without the `v`, and that `ctx list` exits 0. Then `sha256sum hactl-* > SHA256SUMS`, and the three binaries plus `SHA256SUMS` are uploaded with `gh release upload <tag>`. Binaries are uploaded uncompressed, so `curl -LO` followed by `chmod +x` is the whole install.

## Risks / Trade-offs

- [Ad-hoc signing a SEA-injected Mach-O from Linux could break with a future Node or apple-codesign release] → The spike (task 1.1) passed on Node v26.13.1 with apple-codesign 0.29.0. In a Linux container, `node --build-sea` with `executable` pointed at the darwin-arm64 Node binary wrote a valid arm64 Mach-O, and `rcodesign sign` gave it an ad-hoc signature. On an Apple silicon Mac, `codesign --verify` passed, and after quarantine was cleared, an ESM main script with top-level `await` ran. If this breaks later, the fallback is one `macos-latest` job that builds the macOS target natively and runs `codesign --sign -` (about 1–2 minutes ×10 per release).
- [Two of the three binaries are never run in CI] → linux-x64 is smoke-tested in CI. darwin-arm64 gets a manual check on the first release and after Node upgrades. The build step itself fails loudly if injection fails.
- [SEA is still in active development; config fields may change between Node versions] → Node is pinned in `.node-version` and upgraded on purpose, with the spike-style manual check repeated.
- [Binaries are large, around 100 MB, because each one embeds Node] → Accepted. Compression or a smaller Node build is not worth the complexity now.
- [release-please needs "Allow GitHub Actions to create and approve pull requests" enabled in the repository settings] → This is a manual setup task. Without it, the release job fails with a permissions error.
- [PRs opened with `GITHUB_TOKEN` do not trigger workflows] → There are no other workflows today. If CI checks are added later, the release PR won't run them unless a token or GitHub App is used.

## Migration Plan

Nothing to migrate: there are no earlier releases. The first merge of the release PR creates `v0.1.0`. To roll back a bad release, delete its GitHub release and tag and fix forward. release-please then proposes the next version.
