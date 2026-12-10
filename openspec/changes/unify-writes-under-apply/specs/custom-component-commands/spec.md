## REMOVED Requirements

### Requirement: Trusted custom-component scope
**Reason**: Folded into the `apply` capability as `apply component`; the allowlist, backups and partial pushes are removed.
**Migration**: Use `hactl apply component <domain> --dir <path>`.

### Requirement: Component manifests
**Reason**: Folded into the `apply` capability as `apply component`; the allowlist, backups and partial pushes are removed.
**Migration**: Use `hactl apply component <domain> --dir <path>`.

### Requirement: Pull a verified component tree
**Reason**: Replaced by `hactl get components` and, for exports, `hactl sync pull`.
**Migration**: Use `hactl get components <domain>`.

### Requirement: Push with a manifest precondition
**Reason**: Folded into the `apply` capability as `apply component`; the allowlist, backups and partial pushes are removed.
**Migration**: Use `hactl apply component <domain> --dir <path>`.

### Requirement: Component backups
**Reason**: Folded into the `apply` capability as `apply component`; the allowlist, backups and partial pushes are removed.
**Migration**: Use `hactl apply component <domain> --dir <path>`.

### Requirement: Verified persistence and explicit restart
**Reason**: Folded into the `apply` capability as `apply component`; the allowlist, backups and partial pushes are removed.
**Migration**: Use `hactl apply component <domain> --dir <path>`.
