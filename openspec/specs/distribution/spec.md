# distribution Specification

## Purpose

Defines how `hactl` is versioned, released and distributed: Release Please release PRs and per-version GitHub releases with standalone binaries and npm publication, the `install.sh` installer and the `hactl upgrade` self-replacement.

## Requirements

### Requirement: Release process
The release workflow SHALL use Release Please to open or update one release PR for unreleased commits on `main`, proposing a version from the Conventional Commit types with `bump-minor-pre-major`, and adding a `CHANGELOG.md` section. Merging the PR SHALL tag `vX.Y.Z` and create a GitHub release with that section as notes; nothing else releases.

#### Scenario: Feature before 1.0
- **GIVEN** the last release is `v0.2.1`
- **WHEN** the unreleased commits include a `feat:` commit
- **THEN** the release PR proposes `0.3.0`

#### Scenario: Breaking change before 1.0
- **GIVEN** the last release is `v0.3.0`
- **WHEN** the unreleased commits include a breaking change
- **THEN** the release PR proposes `0.4.0`, not `1.0.0`

#### Scenario: Ordinary push
- **WHEN** a commit other than the release PR merge is pushed to `main`
- **THEN** no tag or GitHub release is created

### Requirement: Version
The version in `package.json`, maintained by Release Please in `.release-please-manifest.json`, SHALL be the runtime version. Tags, releases, changelog headings and `hactl --version` MUST agree on it. `hactl --version` SHALL print it and a newline and exit 0, from a release binary and from source.

#### Scenario: Versions agree
- **GIVEN** `package.json` has version `0.3.0`
- **WHEN** that version is released
- **THEN** the tag and release are `v0.3.0`, `CHANGELOG.md` has a `0.3.0` heading, and the binaries print `0.3.0` for `--version`

### Requirement: Release binaries
Each GitHub release SHALL include standalone binaries `hactl-darwin-arm64`, `hactl-linux-x64` and `hactl-linux-arm64` that run without Node. The Linux binaries target glibc and need the same libraries as Node's, including `libatomic.so.1`; Intel Macs, Windows and musl are not supported. The macOS binary SHALL carry an ad-hoc signature, and every binary a GitHub build-provenance attestation from the release workflow of `houfio/hactl`.

#### Scenario: No Node needed
- **GIVEN** a Linux x64 machine without Node
- **WHEN** a user runs the downloaded `hactl-linux-x64 ctx list`
- **THEN** it behaves as `hactl ctx list` does from source

#### Scenario: Verify a binary
- **WHEN** a user runs `gh attestation verify <binary> --repo houfio/hactl` on a released binary
- **THEN** verification succeeds

### Requirement: npm package
Each release SHALL be published to npm as `hactl` with the release's version, providing the `hactl` command on Node 26 or later without other packages, only after the release's binaries pass their checks, and with npm provenance from the release workflow of `houfio/hactl`, without a stored npm token.

#### Scenario: Install from npm
- **GIVEN** release `v0.6.0` and a machine with Node 26
- **WHEN** a user runs `npm install -g hactl`
- **THEN** `hactl --version` prints `0.6.0`

#### Scenario: Failed release build
- **GIVEN** the release binary fails its smoke test
- **WHEN** the release workflow finishes
- **THEN** that version is not on npm

### Requirement: Verified download and replacement
The installer and `hactl upgrade` SHALL find the release asset through the GitHub releases API, download it from the asset's URL, check its SHA-256 against the digest GitHub lists, stage it in a temporary file in the target folder, verify it by running `--version`, then rename it over `hactl`. A failure MUST leave an existing `hactl` unchanged and no temporary file behind.

#### Scenario: Digest mismatch
- **GIVEN** the downloaded bytes do not match the asset's digest
- **WHEN** the check runs
- **THEN** it fails reporting a digest mismatch, and an existing `hactl` is unchanged

### Requirement: Installer script
`install.sh`, a POSIX `sh` script served from `main`, SHALL install the binary for `uname -s`/`uname -m` (`aarch64` as `arm64`, `x86_64` or `amd64` as `x64`) as `hactl` in `HACTL_INSTALL_DIR` or `~/.local/bin` without `sudo`, from the release `HACTL_VERSION` names (`0.3.0` or `v0.3.0`) or the latest, print the installed version, and say when the folder is not on `PATH`. Other platforms MUST fail naming the platform.

#### Scenario: Latest release
- **GIVEN** a Linux x64 machine and a latest release `v0.3.0`
- **WHEN** a user pipes `install.sh` from `main` to `sh`
- **THEN** `hactl-linux-x64` from `v0.3.0` is installed as `~/.local/bin/hactl` and the version is printed

#### Scenario: Unsupported platform
- **GIVEN** an Intel Mac
- **WHEN** the script runs
- **THEN** it exits non-zero naming `Darwin x86_64` as unsupported, and installs nothing

### Requirement: Installer failures
When the release lookup fails, the asset or its digest is missing, no `sha256sum` or `shasum` exists, or the hashes differ, the script MUST exit non-zero saying which and install nothing. On Linux, when the installed binary cannot load `libatomic.so.1`, it SHALL say to install `libatomic1`.

#### Scenario: No digest available
- **GIVEN** the API response has no digest for the asset
- **WHEN** the script runs
- **THEN** it exits non-zero saying no digest was found, rather than installing unverified

### Requirement: Upgrade command
`hactl upgrade [version]` SHALL replace the running release binary with the latest release, or the given one (`0.2.0` or `v0.2.0`, older or newer), and print `{ "from", "to" }`, changing nothing when already there. A malformed version fails with `usage_error` and an unknown release or asset with `not_found`.

#### Scenario: Latest
- **GIVEN** `hactl` `0.2.0` and a latest release `v0.3.0`
- **WHEN** the user runs `hactl upgrade`
- **THEN** the binary is replaced and the output is `{ "from": "0.2.0", "to": "0.3.0" }`

#### Scenario: Unknown version
- **WHEN** the user runs `hactl upgrade 9.9.9` and no such release exists
- **THEN** it fails with `not_found`, and the running binary is unchanged

### Requirement: Upgrade errors
`upgrade` SHALL run only from a release binary, failing with `not_a_binary` from source or npm (hinting `npm install -g hactl@latest` for npm). An unwritable folder or failed rename fails with `upgrade_not_writable` naming it; a failed download, digest or `--version` check with `download_failed`; GitHub unreachable with `unreachable`.

#### Scenario: npm install
- **GIVEN** `hactl` was installed from npm
- **WHEN** the user runs `hactl upgrade`
- **THEN** it fails with `not_a_binary`, with a hint to run `npm install -g hactl@latest`

#### Scenario: Wrong version inside
- **GIVEN** the asset for `v0.3.0` prints `0.2.9` for `--version`
- **WHEN** `upgrade` checks it
- **THEN** it fails with `download_failed` and the binary is unchanged
