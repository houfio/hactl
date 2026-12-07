# distribution Specification

## Purpose

Defines how `hactl` is versioned, released and distributed: Release Please release PRs and per-version GitHub releases with standalone binaries and npm publication, the `install.sh` installer and the `hactl upgrade` self-replacement.

## Requirements

### Requirement: Release process
The release workflow SHALL use Release Please to open or update a release PR for eligible unreleased commits on `main` (Node release type), proposing a version from the Conventional Commit types with `bump-minor-pre-major`. The PR updates `package.json` and `.release-please-manifest.json` and adds a `CHANGELOG.md` section (one per version, newest first). Merging the PR SHALL tag `vX.Y.Z` and create a GitHub release whose notes are that section; nothing else releases.

#### Scenario: Unreleased commits
- **GIVEN** the last release is `v0.2.0`
- **WHEN** `fix: handle empty contexts file` is pushed to `main`
- **THEN** one release PR proposes `0.2.1` and lists that fix in `CHANGELOG.md`

#### Scenario: Further pushes
- **GIVEN** a release PR is open
- **WHEN** another release-worthy commit is pushed to `main`
- **THEN** the same PR is updated to include it

#### Scenario: Feature before 1.0
- **GIVEN** the last release is `v0.2.1`
- **WHEN** the unreleased commits include a `feat:` commit
- **THEN** the release PR proposes `0.3.0`

#### Scenario: Breaking change before 1.0
- **GIVEN** the last release is `v0.3.0`
- **WHEN** the unreleased commits include a breaking change
- **THEN** the release PR proposes `0.4.0`, not `1.0.0`

#### Scenario: Merge
- **GIVEN** the release PR proposes `0.3.0`
- **WHEN** it is merged
- **THEN** tag `v0.3.0` exists and a GitHub release `v0.3.0` has that version's changelog section as its notes

#### Scenario: Ordinary push
- **WHEN** a commit other than the release PR merge is pushed to `main`
- **THEN** no tag or GitHub release is created

### Requirement: Release binaries
Each GitHub release SHALL include a standalone `hactl` binary for each supported platform, named `hactl-<os>-<arch>`, where `<os>` is `darwin` or `linux` (Node's platform names) and `<arch>` is `arm64` or `x64`. A binary MUST run without Node installed.

#### Scenario: Asset names
- **WHEN** a release is created
- **THEN** it includes `hactl-darwin-arm64`, `hactl-linux-x64` and `hactl-linux-arm64`

#### Scenario: No Node needed
- **GIVEN** a Linux x64 machine without Node
- **WHEN** a user downloads `hactl-linux-x64`, makes it executable and runs `./hactl-linux-x64 ctx list`
- **THEN** it behaves as `hactl ctx list` does when run from source

### Requirement: Supported platforms
Binaries SHALL be released for macOS on Apple silicon (arm64), and for glibc-based Linux on x64 and arm64. The Linux binaries need the same system libraries as the official Node binaries, including `libatomic.so.1`. Intel Macs, Windows and musl-based Linux, such as Alpine, are not supported.

#### Scenario: Unsupported platform
- **WHEN** a user looks for a Windows or Intel Mac binary in a release
- **THEN** there is none

#### Scenario: Minimal Linux image
- **GIVEN** a Debian slim image without `libatomic1`
- **WHEN** a user runs `hactl-linux-arm64`
- **THEN** it fails to load `libatomic.so.1`, and works once `libatomic1` is installed

### Requirement: Signed macOS binary
The macOS binary SHALL carry a valid ad-hoc code signature, so it runs on Apple silicon. It is not notarized.

#### Scenario: Run on Apple silicon
- **GIVEN** `hactl-darwin-arm64` was installed with `install.sh`
- **WHEN** the user runs it
- **THEN** macOS runs it and does not kill it for an invalid signature

### Requirement: Build provenance
Each released binary SHALL have a GitHub artifact attestation of its build provenance, signed by the release workflow of `houfio/hactl`.

#### Scenario: Verify a binary
- **GIVEN** a binary downloaded from a release
- **WHEN** a user runs `gh attestation verify <binary> --repo houfio/hactl`
- **THEN** verification succeeds

### Requirement: npm package
Each release SHALL be published to the npm registry as `hactl` with the release's version, providing the `hactl` command on Node 26 or later without installing other packages, and only after the release's binaries pass their checks. The published version SHALL carry npm provenance naming the release workflow of `houfio/hactl`; the workflow MUST NOT use a stored npm token.

#### Scenario: Install from npm
- **GIVEN** release `v0.6.0` and a machine with Node 26
- **WHEN** a user runs `npm install -g hactl`
- **THEN** `hactl --version` prints `0.6.0`

#### Scenario: Failed release build
- **GIVEN** the release binary fails its smoke test
- **WHEN** the release workflow finishes
- **THEN** that version is not on npm

#### Scenario: Provenance
- **WHEN** a user views a version published by the workflow on npmjs.com
- **THEN** it shows provenance from `houfio/hactl`

### Requirement: Version source and `--version`
The version in `package.json` SHALL be `hactl`'s runtime version, and Release Please SHALL maintain it in `.release-please-manifest.json`. Tags, GitHub releases, changelog headings and `hactl --version` MUST all show that version, tags and releases as `vX.Y.Z`. `hactl --version` SHALL print the version and a newline to standard output and exit 0, both from a release binary and from source.

#### Scenario: Versions agree
- **GIVEN** `package.json` has version `0.3.0`
- **WHEN** that version is released
- **THEN** the tag and the GitHub release are `v0.3.0`, `CHANGELOG.md` has a `0.3.0` heading, and its binaries print `0.3.0` for `--version`

#### Scenario: Release binary
- **GIVEN** the `v0.3.0` binary
- **WHEN** a user runs `hactl --version`
- **THEN** it prints `0.3.0` and exits 0

#### Scenario: From source
- **GIVEN** a checkout whose `package.json` has version `0.3.0`
- **WHEN** `hactl --version` runs from source
- **THEN** it prints `0.3.0`

### Requirement: Verified download and replacement
The installer and `hactl upgrade` SHALL look up the release's asset through the GitHub releases API, download it from the asset's own URL and check the download's SHA-256 against the digest GitHub lists. The file SHALL be staged in a temporary file in the target folder, made executable and verified by running `--version`, then renamed over `hactl`. A failed download or check MUST leave an existing `hactl` unchanged and no temporary file behind.

#### Scenario: Digest mismatch
- **GIVEN** the downloaded bytes do not match the asset's digest
- **WHEN** the check runs
- **THEN** it fails reporting a digest mismatch, and an existing `hactl` is unchanged

#### Scenario: Interrupted download
- **GIVEN** `hactl` is already installed
- **WHEN** the download fails partway
- **THEN** the existing `hactl` still works and the target folder has no leftover temporary file

### Requirement: Installer script
The repo SHALL provide `install.sh`, a POSIX `sh` script served from `main` at `https://raw.githubusercontent.com/houfio/hactl/main/install.sh`. Run with no configuration, it SHALL download the latest release's binary for the current platform and install it as `hactl`, printing the installed version.

#### Scenario: Latest release
- **GIVEN** a Linux x64 machine and a latest release `v0.3.0`
- **WHEN** a user runs `curl -fsSL https://raw.githubusercontent.com/houfio/hactl/main/install.sh | sh`
- **THEN** `hactl-linux-x64` from `v0.3.0` is installed as `~/.local/bin/hactl`, executable, and the script prints the installed version

### Requirement: Platform detection
The script SHALL offer `hactl-darwin-arm64`, `hactl-linux-arm64` and `hactl-linux-x64` based on `uname -s` and `uname -m`, treating `aarch64` as `arm64` and `x86_64` or `amd64` as `x64`. Any other combination, including Darwin x64, MUST exit non-zero naming the platform as unsupported and install nothing. The script does not detect musl upfront; it verifies the downloaded executable runs.

#### Scenario: Unsupported platform
- **GIVEN** an Intel Mac
- **WHEN** the script runs
- **THEN** it exits non-zero naming `Darwin x86_64` as unsupported, and installs nothing

### Requirement: Install options
`HACTL_VERSION` SHALL select a release — `0.3.0` and `v0.3.0` mean `v0.3.0`; without it the latest release is installed. The script SHALL install into `HACTL_INSTALL_DIR` or `~/.local/bin`, creating the directory if needed, MUST NOT use `sudo`, and SHALL say when the directory is not on `PATH` and how to add it.

#### Scenario: Pinned version
- **WHEN** a user runs the script with `HACTL_VERSION=0.2.0`
- **THEN** the `v0.2.0` binary is installed, even if a later release exists

#### Scenario: Directory not on PATH
- **GIVEN** `~/.local/bin` is not on `PATH`
- **WHEN** the script finishes
- **THEN** it prints a note that the directory must be added to `PATH`

### Requirement: Installer failure modes
When the release lookup fails, the asset is missing, no digest is listed, no hashing tool (`sha256sum` or `shasum -a 256`) exists, or the hashes differ, the script MUST exit non-zero saying which and install nothing.

#### Scenario: Unknown version
- **WHEN** `HACTL_VERSION` names a release that does not exist
- **THEN** the script exits non-zero saying the release lookup failed, and leaves any existing `hactl` untouched

#### Scenario: No digest available
- **GIVEN** the API response has no digest for the asset
- **WHEN** the script runs
- **THEN** it exits non-zero saying no digest was found, rather than installing unverified

#### Scenario: API unavailable
- **GIVEN** the GitHub API call fails, for example on rate limiting
- **WHEN** the script runs
- **THEN** it exits non-zero saying the release lookup failed

### Requirement: Linux library note
On Linux, when the installed binary fails to run because `libatomic.so.1` is missing, the script SHALL say to install `libatomic1`.

#### Scenario: Minimal image
- **GIVEN** a Debian slim image without `libatomic1`
- **WHEN** the version check fails
- **THEN** the script's error mentions installing `libatomic1`

### Requirement: Upgrade command
`hactl upgrade [version]` SHALL replace the running binary with the release binary for the current platform: the latest release without an argument, or the given release (`0.2.0` or `v0.2.0`, older or newer). A malformed version fails with `usage_error`. It SHALL print `{ "from": "<running version>", "to": "<installed version>" }` and change nothing when already on the target.

#### Scenario: Latest
- **GIVEN** `hactl` `0.2.0` and a latest release `v0.3.0`
- **WHEN** the user runs `hactl upgrade`
- **THEN** the binary is replaced, `hactl --version` prints `0.3.0`, and the output is `{ "from": "0.2.0", "to": "0.3.0" }`

#### Scenario: Specific version
- **GIVEN** `hactl` `0.3.0`
- **WHEN** the user runs `hactl upgrade v0.2.0`
- **THEN** the binary becomes `0.2.0` and the output is `{ "from": "0.3.0", "to": "0.2.0" }`

#### Scenario: Already there
- **GIVEN** `hactl` `0.3.0` is the latest release
- **WHEN** the user runs `hactl upgrade`
- **THEN** nothing is downloaded or changed and the output is `{ "from": "0.3.0", "to": "0.3.0" }`

#### Scenario: Unknown version
- **WHEN** the user runs `hactl upgrade 9.9.9` and no such release exists
- **THEN** it fails with `not_found`, and the running binary is unchanged

#### Scenario: Malformed version
- **WHEN** the user runs `hactl upgrade 2.0`
- **THEN** it fails with `usage_error` without looking up a release

### Requirement: Upgrade errors
`upgrade` SHALL run only from a release binary; from source or an npm install it fails with `not_a_binary`, the npm case hinting `npm install -g hactl@latest`. An unwritable folder or a failed staging or rename fails with `upgrade_not_writable` naming it, and cleanup MUST NOT mask the original error. Reachability is `unreachable`, a missing release or asset `not_found`, a failed download, digest or `--version` check (must print the target version) `download_failed`.

#### Scenario: Wrong version inside
- **GIVEN** the asset for `v0.3.0` prints `0.2.9` for `--version`
- **WHEN** `upgrade` checks it
- **THEN** it fails with `download_failed` and the binary is unchanged

#### Scenario: From source
- **WHEN** `hactl upgrade` runs from a checkout
- **THEN** it fails with `not_a_binary`

#### Scenario: System folder
- **GIVEN** `hactl` is at `/usr/local/bin/hactl`, owned by root, and the user is not root
- **WHEN** the user runs `hactl upgrade`
- **THEN** it fails with `upgrade_not_writable` naming `/usr/local/bin`, with a hint to rerun with the needed permissions

#### Scenario: npm install
- **GIVEN** `hactl` was installed from npm
- **WHEN** the user runs `hactl upgrade`
- **THEN** it fails with `not_a_binary`, with a hint to run `npm install -g hactl@latest`

#### Scenario: Offline
- **GIVEN** GitHub cannot be reached
- **WHEN** the user runs `hactl upgrade`
- **THEN** it fails with `unreachable`
