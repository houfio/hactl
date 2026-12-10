## REMOVED Requirements

### Requirement: Reload an exact config entry
**Reason**: Reload is an existing service and removal is an `apply` kind.
**Migration**: Use `hactl call homeassistant.reload_config_entry` or `hactl apply integration <entry-id> --delete`.

### Requirement: Unknown reload outcome
**Reason**: Reload is an existing service and removal is an `apply` kind.
**Migration**: Use `hactl call homeassistant.reload_config_entry` or `hactl apply integration <entry-id> --delete`.

### Requirement: Preview config-entry removal
**Reason**: Reload is an existing service and removal is an `apply` kind.
**Migration**: Use `hactl call homeassistant.reload_config_entry` or `hactl apply integration <entry-id> --delete`.

### Requirement: Guarded config-entry removal
**Reason**: Reload is an existing service and removal is an `apply` kind.
**Migration**: Use `hactl call homeassistant.reload_config_entry` or `hactl apply integration <entry-id> --delete`.
