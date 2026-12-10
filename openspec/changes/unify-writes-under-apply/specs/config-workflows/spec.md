## REMOVED Requirements

### Requirement: Read automations, scripts and scenes
**Reason**: Moved to `resources`.
**Migration**: None.

### Requirement: Pre-flight reference validation
**Reason**: Folded into the `apply` capability; backups and rollback are removed.
**Migration**: Use `hactl apply`; keep previous configs with `hactl get` or Git.

### Requirement: Config input
**Reason**: Folded into the `apply` capability; backups and rollback are removed.
**Migration**: Use `hactl apply`; keep previous configs with `hactl get` or Git.

### Requirement: Dry-run preview
**Reason**: Folded into the `apply` capability; backups and rollback are removed.
**Migration**: Use `hactl apply`; keep previous configs with `hactl get` or Git.

### Requirement: Delete and no-op
**Reason**: Folded into the `apply` capability; backups and rollback are removed.
**Migration**: Use `hactl apply`; keep previous configs with `hactl get` or Git.

### Requirement: Optimistic concurrency with `--if-hash`
**Reason**: Folded into the `apply` capability; backups and rollback are removed.
**Migration**: Use `hactl apply`; keep previous configs with `hactl get` or Git.

### Requirement: YAML-defined IDs are not shadowed
**Reason**: Folded into the `apply` capability; backups and rollback are removed.
**Migration**: Use `hactl apply`; keep previous configs with `hactl get` or Git.

### Requirement: Automatic backup and read-back verification
**Reason**: Folded into the `apply` capability; backups and rollback are removed.
**Migration**: Use `hactl apply`; keep previous configs with `hactl get` or Git.

### Requirement: Read-back allows for how HA stores configs
**Reason**: Folded into the `apply` capability; backups and rollback are removed.
**Migration**: Use `hactl apply`; keep previous configs with `hactl get` or Git.

### Requirement: Rollback from local backup
**Reason**: Folded into the `apply` capability; backups and rollback are removed.
**Migration**: Use `hactl apply`; keep previous configs with `hactl get` or Git.

### Requirement: Restore requires a fresh live precondition
**Reason**: Folded into the `apply` capability; backups and rollback are removed.
**Migration**: Use `hactl apply`; keep previous configs with `hactl get` or Git.

### Requirement: Component rollback
**Reason**: Folded into the `apply` capability; backups and rollback are removed.
**Migration**: Use `hactl apply`; keep previous configs with `hactl get` or Git.
