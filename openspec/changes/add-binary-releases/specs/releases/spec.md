# Spec Delta

## Purpose

Defines how `hactl` is versioned and released: one release PR with a generated changelog, a GitHub release per version, and standalone binaries that run without Node.

## ADDED Requirements

### Requirement: Single version source
The version in `package.json` SHALL be `hactl`'s one version. Tags, GitHub releases, changelog headings and `hactl --version` MUST all show that version, with tags and releases as `vX.Y.Z`.

#### Scenario: Versions agree
- **GIVEN** `package.json` has version `0.3.0`
- **WHEN** that version is released
- **THEN** the tag and the GitHub release are `v0.3.0`, `CHANGELOG.md` has a `0.3.0` heading, and its binaries print `0.3.0` for `--version`

### Requirement: Release PR
While `main` has commits that are not yet released, there SHALL be exactly one open release PR. It bumps the version in `package.json` and adds those commits to `CHANGELOG.md`. Each push to `main` updates the same PR rather than opening a new one.

#### Scenario: Unreleased commits
- **GIVEN** the last release is `v0.2.0`
- **WHEN** `fix: handle empty contexts file` is pushed to `main`
- **THEN** one release PR proposes `0.2.1` and lists that fix in `CHANGELOG.md`

#### Scenario: Further pushes
- **GIVEN** a release PR is open
- **WHEN** another commit is pushed to `main`
- **THEN** the same PR is updated to include it

### Requirement: Version bump from commit types
The next version SHALL follow from the Conventional Commit types since the last release. Before 1.0.0, a breaking change or `feat:` bumps the minor version and anything else bumps the patch. From 1.0.0 on, a breaking change bumps the major version, `feat:` the minor and `fix:` the patch.

#### Scenario: Feature before 1.0
- **GIVEN** the last release is `v0.2.1`
- **WHEN** the unreleased commits include a `feat:` commit
- **THEN** the release PR proposes `0.3.0`

#### Scenario: Breaking change before 1.0
- **GIVEN** the last release is `v0.3.0`
- **WHEN** the unreleased commits include a breaking change
- **THEN** the release PR proposes `0.4.0`, not `1.0.0`

### Requirement: Changelog
`CHANGELOG.md` SHALL have one section per released version, newest first. Each section lists the version's user-facing commits grouped by type (features, bug fixes) and links each commit. Commits of other types, such as `chore:`, MUST NOT appear.

#### Scenario: Chore commits left out
- **GIVEN** the unreleased commits are `feat: add ctx rename` and `chore: archive add-ctx-rename`
- **THEN** the release PR's changelog section lists the feature and not the chore

### Requirement: Merging the release PR releases
Merging the release PR SHALL tag the merge commit `vX.Y.Z` and create a GitHub release for that tag. The release notes are that version's changelog section. No release happens without merging that PR.

#### Scenario: Merge
- **GIVEN** the release PR proposes `0.3.0`
- **WHEN** it is merged
- **THEN** tag `v0.3.0` exists and a GitHub release `v0.3.0` has that version's changelog section as its notes

#### Scenario: Ordinary push
- **WHEN** a commit other than the release PR merge is pushed to `main`
- **THEN** no tag or GitHub release is created

### Requirement: Daily release
Every day at midnight UTC, an open release PR SHALL be merged automatically, which releases its version as if it had been merged by hand. When no release PR is open, the daily run does nothing. Merging the release PR by hand before then remains possible.

#### Scenario: Release PR open at midnight
- **GIVEN** the release PR proposes `0.3.0` and is open at 00:00 UTC
- **WHEN** the daily run happens
- **THEN** the PR is merged, and tag `v0.3.0`, its GitHub release and its binaries exist

#### Scenario: Nothing to release
- **GIVEN** every commit on `main` since the last release is a `chore:` commit
- **WHEN** the daily run happens
- **THEN** no PR is merged and no tag or GitHub release is created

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

### Requirement: Checksums
Each GitHub release SHALL include a `SHA256SUMS` file with one SHA-256 line for each binary in that release, in the format `sha256sum -c` accepts.

#### Scenario: Verify a download
- **GIVEN** a user downloaded `hactl-linux-x64` and `SHA256SUMS` from the same release
- **WHEN** they run `sha256sum -c --ignore-missing SHA256SUMS`
- **THEN** it reports `hactl-linux-x64: OK`

### Requirement: Signed macOS binary
The macOS binary SHALL carry a valid ad-hoc code signature, so it runs on Apple silicon once the quarantine flag is cleared. It is not notarized.

#### Scenario: Run on Apple silicon
- **GIVEN** `hactl-darwin-arm64` was downloaded and its quarantine flag cleared with `xattr -d com.apple.quarantine`
- **WHEN** the user runs it
- **THEN** macOS runs it and does not kill it for an invalid signature

### Requirement: Version flag
`hactl --version` SHALL print the version followed by a newline to standard output and exit 0. This holds for a release binary and for running from source.

#### Scenario: Release binary
- **GIVEN** the `v0.3.0` binary
- **WHEN** a user runs `hactl --version`
- **THEN** it prints `0.3.0` and exits 0

#### Scenario: From source
- **GIVEN** a checkout whose `package.json` has version `0.3.0`
- **WHEN** `hactl --version` runs from source
- **THEN** it prints `0.3.0`

### Requirement: Install instructions
The README SHALL explain how to download the binary for a platform, verify it against `SHA256SUMS`, make it executable, and on macOS clear the quarantine flag.

#### Scenario: macOS install
- **WHEN** a user follows the README to install on macOS
- **THEN** the steps include `xattr -d com.apple.quarantine` on the downloaded binary
