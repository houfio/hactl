# Tasks

## 1. Signing spike

- [x] 1.1 In a Linux environment (a local `linux/amd64` container or a throwaway workflow run), build a `darwin-arm64` SEA of a hello-world ESM script with `node --build-sea`, using `executable` pointed at the official darwin-arm64 Node binary of the same version, and ad-hoc sign it with `rcodesign`. Verify by copying it to an Apple silicon Mac, clearing quarantine, and running it.
- [x] 1.2 Record the outcome in `design.md`. If signing worked, note the `rcodesign` version and command. If it failed, switch the macOS target to the single-macOS-job fallback and update this task list to match. Verify `design.md` and `tasks.md` agree on where the macOS binary is built.

## 2. Bundle and version flag

- [x] 2.1 Add esbuild as a dev dependency. Change `npm run build` to bundle `src/cli.ts` into one ESM file at `dist/cli.js` (platform node, target Node 26, shebang kept). Remove `tsconfig.build.json`. Verify `npm run check` passes and `node dist/cli.js ctx list` works with no `node_modules` present next to it.
- [x] 2.2 Import `package.json` as JSON in `src/app.ts` and pass its version to stricli's `versionInfo`, with the npm version check off. Verify with a test that `hactl --version` prints the `package.json` version and a newline to stdout and exits 0, and check that the bundled `dist/cli.js --version` prints the same.
- [x] 2.3 Add `.node-version` with the exact Node 26 version used for building, and verify `node --version` matches it locally.

## 3. SEA build script

- [x] 3.1 Write `scripts/build-sea.ts`. For each target (`darwin-arm64`, `linux-x64`, `linux-arm64`), it downloads the official Node binary for the version in `.node-version` to a cache folder, checks it against `SHASUMS256.txt`, writes a SEA config (`mainFormat: module`, code cache and snapshot off, `disableExperimentalSEAWarning: true`, `execArgvExtension: none`), and runs `node --build-sea` to produce `hactl-<os>-<arch>`. It fails if the running Node version differs from `.node-version`. Verify by running it locally and checking that the host's binary runs `--version` and `ctx list`.
- [x] 3.2 Add ad-hoc signing of the macOS output with the tool and command from 1.2, and add `SHA256SUMS` generation. Verify `codesign --verify` passes on `hactl-darwin-arm64` on a Mac and `sha256sum -c SHA256SUMS` passes.
- [x] 3.3 Add an npm script (such as `build:sea`) and git-ignore the output and cache folders. Verify a clean `git status` after a build.

## 4. Release automation

- [x] 4.1 Add `release-please-config.json` (`release-type: node`, `bump-minor-pre-major: true`, `include-v-in-tag: true`) and `.release-please-manifest.json` at `0.0.0`. Verify with release-please's CLI in dry-run mode, or by checking the files against its documented schema.
- [x] 4.2 Add `.github/workflows/release.yml`: on push to `main`, a `release-please` job with `contents: write` and `pull-requests: write`, and a `build` job that runs only when `release_created`. The build job checks out the tag, uses `setup-node` with `.node-version`, caches Node downloads, runs `npm ci`, `npm run build` and the SEA build, smoke-tests `hactl-linux-x64` (`--version` equals the tag without `v`, and `ctx list` exits 0 with a temporary `XDG_CONFIG_HOME`), and uploads the three binaries and `SHA256SUMS` with `gh release upload`. Verify with `actionlint` locally.
- [x] 4.3 Enable the one-time repository setting "Allow GitHub Actions to create and approve pull requests" (maintainer setup, not README material). Verify the setting is enabled on the repository.
- [ ] 4.4 Add a daily midnight UTC schedule to `.github/workflows/release.yml`. On scheduled runs, squash-merge the open PR labelled `autorelease: pending` (if any) before the release-please step, so the same run creates the release and builds. Verify with `actionlint`, and confirm the merge step is skipped on push runs.

## 5. Install docs

- [x] 5.1 Add an Install section to `README.md`: download `hactl-<os>-<arch>` and `SHA256SUMS` from the latest release, verify with `sha256sum -c --ignore-missing` (or `shasum -a 256 -c` on macOS), `chmod +x`, clear quarantine on macOS with `xattr -d com.apple.quarantine`, and move the binary onto `PATH`. List the supported platforms, and document `hactl --version`. Verify by following the steps against a locally built binary.

## 6. First release

- [x] 6.1 Push to `main` and verify a release PR appears proposing `0.1.0`, with a `CHANGELOG.md` that lists `feat:` commits and no `chore:` commits.
- [ ] 6.2 Let the midnight UTC run merge the release PR, and verify: the PR was merged by the scheduled run, tag `v0.1.0`, a GitHub release with the changelog as its notes, the three binaries and `SHA256SUMS` attached, and the job's run time in the expected range of a few minutes.
- [ ] 6.3 Download `hactl-darwin-arm64` from the release, follow the README install steps on a Mac, and verify `hactl --version` prints `0.1.0`.

## Workflow follow-up

- Archive the change once the first release has been checked.
