# installation Specification

## Purpose

Defines the installer script that puts a release binary of `hactl` on a machine.

## Requirements

### Requirement: Installer script
The repo SHALL provide `install.sh`, a POSIX `sh` script served from `main` at `https://raw.githubusercontent.com/houfio/hactl/main/install.sh`. Run with no configuration, it SHALL download the latest release's binary for the current platform and install it as `hactl`.

#### Scenario: Latest release
- **GIVEN** a Linux x64 machine and a latest release `v0.3.0`
- **WHEN** a user runs `curl -fsSL https://raw.githubusercontent.com/houfio/hactl/main/install.sh | sh`
- **THEN** `hactl-linux-x64` from `v0.3.0` is installed as `~/.local/bin/hactl`, executable, and the script prints the installed version

### Requirement: Platform detection
The script SHALL offer `hactl-darwin-arm64`, `hactl-linux-arm64`, and `hactl-linux-x64` based on `uname -s` and `uname -m`. It SHALL treat `aarch64` as `arm64` and `x86_64` or `amd64` as `x64`. For any other OS and architecture combination, including Darwin x64, it MUST exit non-zero, install nothing, and say which platform is unsupported. Linux assets require glibc; the script does not detect musl upfront, but verifies that the downloaded executable runs before installing it.

#### Scenario: Unsupported platform
- **GIVEN** an Intel Mac
- **WHEN** the script runs
- **THEN** it exits non-zero naming `Darwin x86_64` as unsupported, and installs nothing

### Requirement: Version selection
`HACTL_VERSION` SHALL select a release: both `0.3.0` and `v0.3.0` mean the release `v0.3.0`. Without it, the latest release is installed.

#### Scenario: Pinned version
- **WHEN** a user runs the script with `HACTL_VERSION=0.2.0`
- **THEN** the `v0.2.0` binary is installed, even if a later release exists

#### Scenario: Unknown version
- **WHEN** `HACTL_VERSION` names a release that does not exist
- **THEN** the script exits non-zero saying the release was not found, and leaves any existing `hactl` untouched

### Requirement: Install location
The script SHALL install into `HACTL_INSTALL_DIR` when set, otherwise `~/.local/bin`, creating the directory if needed, and MUST NOT use `sudo`. When the directory is not on `PATH`, it SHALL say so and show how to add it.

#### Scenario: Directory not on PATH
- **GIVEN** `~/.local/bin` is not on `PATH`
- **WHEN** the script finishes
- **THEN** it prints a note that the directory must be added to `PATH`

### Requirement: Verified download
The script SHALL look up the release's asset through the GitHub releases API and download it from the asset's own URL. It MUST check that the download's SHA-256 matches the digest GitHub lists for that asset, using `sha256sum` or `shasum -a 256`. When the lookup fails, the digest is missing, no hashing tool exists, or the hashes differ, it MUST exit non-zero saying which, and install nothing.

#### Scenario: Digest mismatch
- **GIVEN** the downloaded bytes do not match the asset's digest
- **WHEN** the script checks them
- **THEN** it exits non-zero reporting a digest mismatch, and an existing `hactl` is unchanged

#### Scenario: No digest available
- **GIVEN** the API response has no digest for the asset
- **WHEN** the script runs
- **THEN** it exits non-zero saying no digest was found, rather than installing unverified

#### Scenario: API unavailable
- **GIVEN** the GitHub API call fails, for example on rate limiting
- **WHEN** the script runs
- **THEN** it exits non-zero saying the release lookup failed

### Requirement: Safe replacement
The script SHALL download to a temporary file in the install directory, verify it, make it executable, check that it runs `--version`, and only then rename it over `hactl`. A failed download or check MUST leave an existing `hactl` unchanged and no temporary file behind.

#### Scenario: Interrupted download
- **GIVEN** `hactl` is already installed
- **WHEN** the download fails partway
- **THEN** the existing `hactl` still works and the install directory has no leftover temporary file

### Requirement: Linux library note
On Linux, when the installed binary fails to run because `libatomic.so.1` is missing, the script SHALL say to install `libatomic1`.

#### Scenario: Minimal image
- **GIVEN** a Debian slim image without `libatomic1`
- **WHEN** the version check fails
- **THEN** the script's error mentions installing `libatomic1`
