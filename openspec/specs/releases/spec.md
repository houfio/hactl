# releases Specification

## Purpose

Defines how `hactl` is versioned and released: Release Please generates release PRs and changelogs for eligible commits, with a GitHub release per version and standalone binaries that run without Node.

## Requirements

### Requirement: Single version source
The version in `package.json` SHALL be `hactl`'s runtime version. Release Please SHALL maintain the corresponding version in `.release-please-manifest.json`. Tags, GitHub releases, changelog headings and `hactl --version` MUST all show that version, with tags and releases as `vX.Y.Z`.

#### Scenario: Versions agree
- **GIVEN** `package.json` has version `0.3.0`
- **WHEN** that version is released
- **THEN** the tag and the GitHub release are `v0.3.0`, `CHANGELOG.md` has a `0.3.0` heading, and its binaries print `0.3.0` for `--version`

### Requirement: Release PR
The workflow SHALL use Release Please to open or update a release PR for eligible unreleased commits on `main`. The PR updates the package and manifest versions and adds the generated changelog. Eligibility follows Release Please defaults for the Node release type; an unreleased commit alone does not guarantee a release PR.

#### Scenario: Unreleased commits
- **GIVEN** the last release is `v0.2.0`
- **WHEN** `fix: handle empty contexts file` is pushed to `main`
- **THEN** one release PR proposes `0.2.1` and lists that fix in `CHANGELOG.md`

#### Scenario: Further pushes
- **GIVEN** a release PR is open
- **WHEN** another release-worthy commit is pushed to `main`
- **THEN** the same PR is updated to include it

### Requirement: Version bump from commit types
Release Please SHALL determine the next version from release-worthy Conventional Commits using its Node release policy and `bump-minor-pre-major`. Before 1.0.0, a breaking change or `feat:` bumps the minor version. From 1.0.0 on, a breaking change bumps the major version and `feat:` the minor. If no higher bump applies, a `fix:` bumps the patch.

#### Scenario: Feature before 1.0
- **GIVEN** the last release is `v0.2.1`
- **WHEN** the unreleased commits include a `feat:` commit
- **THEN** the release PR proposes `0.3.0`

#### Scenario: Breaking change before 1.0
- **GIVEN** the last release is `v0.3.0`
- **WHEN** the unreleased commits include a breaking change
- **THEN** the release PR proposes `0.4.0`, not `1.0.0`

### Requirement: Changelog
`CHANGELOG.md` SHALL have one section per released version, newest first. Release Please generates linked entries grouped by its default visible types, including Features, Bug Fixes and Performance Improvements; ordinary `chore:` commits are not displayed.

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

### Requirement: Release binaries
Each GitHub release SHALL include a standalone `hactl` binary for each supported platform, named `hactl-<os>-<arch>`, where `<os>` is `darwin` or `linux` (Node's platform names) and `<arch>` is `arm64` or `x64`. A binary MUST run without Node installed.

#### Scenario: Asset names
- **WHEN** a release is created
- **THEN** it includes `hactl-darwin-arm64`, `hactl-linux-x64` and `hactl-linux-arm64`

#### Scenario: No Node needed
- **GIVEN** a Linux x64 machine without Node
- **WHEN** a user downloads `hactl-linux-x64`, makes it executable and runs `./hactl-linux-x64 ctx list`
- **THEN** it behaves as `hactl ctx list` does when run from source

### Requirement: Build provenance
Each released binary SHALL have a GitHub artifact attestation of its build provenance, signed by the release workflow of `houfio/hactl`.

#### Scenario: Verify a binary
- **GIVEN** a binary downloaded from a release
- **WHEN** a user runs `gh attestation verify <binary> --repo houfio/hactl`
- **THEN** verification succeeds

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

### Requirement: npm package
Each release SHALL be published to the npm registry as `hactl`, with the release's version. Installing it MUST provide the `hactl` command on Node 26 or later, without installing other packages. The package is published only after the release's binaries pass their checks.

#### Scenario: Install from npm
- **GIVEN** release `v0.6.0` and a machine with Node 26
- **WHEN** a user runs `npm install -g hactl`
- **THEN** `hactl --version` prints `0.6.0`

#### Scenario: Failed release build
- **GIVEN** the release binary fails its smoke test
- **WHEN** the release workflow finishes
- **THEN** that version is not on npm

### Requirement: npm provenance
Each version published by the release workflow SHALL carry npm provenance naming that workflow of `houfio/hactl`. The workflow MUST NOT use a stored npm token.

#### Scenario: Provenance
- **WHEN** a user views a version published by the workflow on npmjs.com
- **THEN** it shows provenance from `houfio/hactl`
