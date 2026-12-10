# Spec Delta

## MODIFIED Requirements

### Requirement: Component rollback
`hactl rollback <backup-id>` SHALL accept component backups, bound to their context name, normalized URL, SSH target and install, failing with `usage_error` before connecting on a mismatch. `--dry-run` SHALL print the live manifest hash and the redacted backup paths that differ from live. A restore SHALL require `--if-hash` of the live manifest, lay the backup's files over the live tree without removing any, and verify by read-back.

#### Scenario: Restore replaced files
- **GIVEN** a push replaced `__init__.py` and wrote a backup
- **WHEN** the user runs rollback for it with the current live manifest hash
- **THEN** `__init__.py` has its previous bytes, files the push added remain, and the output reports `restartRequired: true`

#### Scenario: Restore removed files
- **GIVEN** a push with `--remove-missing` removed `legacy.py` and wrote a backup
- **WHEN** the user runs rollback for it with the current live manifest hash
- **THEN** `legacy.py` is back with its previous bytes

#### Scenario: Live tree changed after the preview
- **WHEN** the live manifest hash differs from `--if-hash` at restore time
- **THEN** rollback fails with `conflict` and changes no file

#### Scenario: Backup for another target
- **WHEN** the active context's SSH target or install differs from the backup's
- **THEN** rollback fails with `usage_error` without connecting
