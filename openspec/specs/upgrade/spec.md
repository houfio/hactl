# upgrade Specification

## Purpose

Defines `hactl upgrade`, which replaces the running binary with another release.

## Requirements

### Requirement: Upgrade command
`hactl upgrade [version]` SHALL replace the running binary with the release binary for the current platform. With no `version` it uses the latest release. With one (`0.2.0` or `v0.2.0`) it uses that release, whether older or newer than the running one. It prints JSON on success: `{ "from": "<running version>", "to": "<installed version>" }`.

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

### Requirement: Verified download
Before replacing the binary, `upgrade` SHALL check that the download's SHA-256 matches the digest GitHub lists for that release asset, and that running the downloaded file with `--version` prints the target version. A mismatch or failure MUST fail with `download_failed` and leave the running binary unchanged.

#### Scenario: Digest mismatch
- **GIVEN** the downloaded bytes do not match the asset's digest
- **WHEN** `upgrade` checks them
- **THEN** it fails with `download_failed` and the binary is unchanged

#### Scenario: Wrong version inside
- **GIVEN** the asset for `v0.3.0` prints `0.2.9` for `--version`
- **WHEN** `upgrade` checks it
- **THEN** it fails with `download_failed` and the binary is unchanged

### Requirement: Atomic replacement
`upgrade` SHALL write the download to a temporary file in the same folder as the running binary and rename it over the binary. It MUST NOT write into the existing file. If staging or replacing the binary fails, it SHALL report `upgrade_not_writable` and name the binary path. On failure it SHALL attempt to remove the temporary file without masking the original error if cleanup also fails.

#### Scenario: Failure midway
- **WHEN** the download is interrupted
- **THEN** the running binary is intact and no temporary file remains next to it

### Requirement: Release binaries only
`upgrade` SHALL run only from a release binary. From source, or under `node`, it MUST fail with `not_a_binary` and change nothing. When the binary's folder is not writable, it MUST fail with `upgrade_not_writable`, naming the folder.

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

### Requirement: Upgrade errors
`upgrade` SHALL report failure to reach GitHub as `unreachable`, a missing release or asset as `not_found`, and a failed download or verification as `download_failed`. `not_a_binary`, `upgrade_not_writable` and `download_failed` are new stable error codes.

#### Scenario: Offline
- **GIVEN** GitHub cannot be reached
- **WHEN** the user runs `hactl upgrade`
- **THEN** it fails with `unreachable`
