# custom-component-commands Specification

## Purpose

Lets an operator pull and push explicitly allowed custom component trees over the context's SSH route, with a reviewed preview, a live precondition and verified results.

## Requirements

### Requirement: Trusted custom-component scope
`hactl components pull <domain>` and `hactl components push <domain>` SHALL use the active context's SSH route and its `components` allowlist. They SHALL access only `custom_components/<domain>` under the resolved HA config folder. A context without SSH SHALL fail with `ssh_not_configured`, and a domain not on the allowlist with `usage_error`, both before any transfer. Workspace or project data SHALL NOT supply paths, commands or connection settings.

#### Scenario: Domain not allowed
- **WHEN** the user names a domain missing from the context's allowlist
- **THEN** it fails with `usage_error` without reading or writing that component

### Requirement: Component manifests
A component SHALL be fingerprinted by a sorted manifest of its relative regular file paths and SHA-256 digests, excluding `__pycache__` folders and `.pyc` files. Symlinks, hard links, special files, paths escaping the tree and trees over the documented bounds SHALL be refused on either side. Only a successful existence check SHALL confirm a missing tree.

#### Scenario: Runtime caches
- **GIVEN** the live component holds `__pycache__` files written by Python
- **WHEN** the user previews a push of the same source files
- **THEN** the preview reports no change

#### Scenario: Link out of the tree
- **WHEN** the source tree contains a symlink
- **THEN** neither command follows it or transfers any file

### Requirement: Pull a verified component tree
`hactl components pull <domain> --out <directory>` SHALL export the tree to a new local directory only after it matches the remote manifest, without changing HA or replacing local files, and print the manifest hash. `--dry-run` SHALL print the redacted file list and hash without writing.

#### Scenario: Interrupted export
- **WHEN** the transfer fails or the remote tree changes before the files match
- **THEN** no output directory is created

### Requirement: Push with a manifest precondition
`hactl components push <domain> --from <directory>` SHALL support a read-only `--dry-run` listing added, changed and, with `--remove-missing`, removed files and the live manifest hash or confirmed absence. A push SHALL require exactly one of `--if-hash <sha256>` or `--if-absent` and recheck it immediately before replacing files, failing with `conflict` on a mismatch. Without `--remove-missing`, a desired tree that omits a live file SHALL be refused.

#### Scenario: Live file edited after the preview
- **WHEN** the remote manifest hash differs at dispatch
- **THEN** push fails with `conflict` and leaves the tree untouched

#### Scenario: Omitted file without the flag
- **WHEN** the source omits a file that is live and `--remove-missing` is not given
- **THEN** push fails with `conflict`, naming `--remove-missing`, and changes no file

#### Scenario: Remove a dropped module
- **WHEN** the source omits `legacy.py` and the user pushes with `--remove-missing --if-hash <hash>`
- **THEN** `legacy.py` is removed after the new files are in place, folders left empty are removed, and the result lists it under `removed`

#### Scenario: Empty source
- **WHEN** the source folder has no files and `--remove-missing` is given
- **THEN** push fails with `usage_error` before connecting

### Requirement: Component backups
A matching no-op SHALL write nothing. Before replacing or removing existing files, push SHALL write a standard backup in `backups/` holding those files' bytes, the live manifest, the context name, normalized URL, SSH target and install, and print its `backupId`; a push that only adds files writes no backup. Raw file and backup bytes SHALL NOT appear in output or errors.

#### Scenario: No-op writes nothing
- **GIVEN** the desired tree matches the live manifest
- **WHEN** the user runs `hactl components push <domain> --from <dir> --if-hash <hash>`
- **THEN** it writes no backup and changes no remote file

#### Scenario: Replaced file is backed up
- **WHEN** a push replaces an existing file
- **THEN** a backup holding that file's previous bytes is written before the replacement and its `backupId` is printed

#### Scenario: Removed file is backed up
- **WHEN** a push with `--remove-missing` removes a live file
- **THEN** the backup holds that file's bytes and is written before the removal

### Requirement: Verified persistence and explicit restart
Push SHALL verify the final remote manifest before reporting success, with `restartRequired: true` for a verified change and `false` for a no-op. A failed or ambiguous transfer SHALL fail, naming verified, unknown and untouched files, including removed files, and SHALL NOT be retried. The commands SHALL NOT run transferred files, check the configuration, reload or restart HA.

#### Scenario: Changed files verify
- **WHEN** the final remote manifest matches the desired tree after a write
- **THEN** push reports `restartRequired: true` without restarting HA

#### Scenario: Removal interrupted
- **WHEN** the transfer ends after some omitted files were removed
- **THEN** push fails, reporting each removed file as verified, unknown or untouched
