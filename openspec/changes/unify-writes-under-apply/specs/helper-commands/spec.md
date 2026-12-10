## REMOVED Requirements

### Requirement: Read helpers
**Reason**: Moved to `resources`.
**Migration**: None.

### Requirement: Orphaned helper entities
**Reason**: Folded into the `apply` capability; `--if-absent`, backups and rollback are removed.
**Migration**: Use `hactl apply helper <domain>.<id>`.

### Requirement: Helper input
**Reason**: Folded into the `apply` capability; `--if-absent`, backups and rollback are removed.
**Migration**: Use `hactl apply helper <domain>.<id>`.

### Requirement: Helper hash and guards
**Reason**: Folded into the `apply` capability; `--if-absent`, backups and rollback are removed.
**Migration**: Use `hactl apply helper <domain>.<id>`.

### Requirement: Create helpers with the requested ID
**Reason**: Folded into the `apply` capability; `--if-absent`, backups and rollback are removed.
**Migration**: Use `hactl apply helper <domain>.<id>`.

### Requirement: Helper preview, backup and read-back
**Reason**: Folded into the `apply` capability; `--if-absent`, backups and rollback are removed.
**Migration**: Use `hactl apply helper <domain>.<id>`.

### Requirement: Delete helpers
**Reason**: Folded into the `apply` capability; `--if-absent`, backups and rollback are removed.
**Migration**: Use `hactl apply helper <domain>.<id>`.

### Requirement: Helper rollback
**Reason**: Folded into the `apply` capability; `--if-absent`, backups and rollback are removed.
**Migration**: Use `hactl apply helper <domain>.<id>`.
