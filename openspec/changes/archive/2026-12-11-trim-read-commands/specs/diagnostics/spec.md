## REMOVED Requirements

### Requirement: One-shot diagnostic bundle
**Reason**: The bundle only combines reads other commands provide.
**Migration**: Use `hactl get entities <id>`, `hactl get integrations --domain <domain>`, `hactl get repairs --domain <domain>`, `hactl related` and `hactl logs --integration <domain>`.

### Requirement: Integration diagnostics in the bundle
**Reason**: Removed with `hactl diagnose`.
**Migration**: Download diagnostics from the Home Assistant UI.

### Requirement: Bounded diagnostic lists
**Reason**: Already covered by `resources` "Bounded lists and counts", which applies to every `get` list.
**Migration**: None.

### Requirement: Missing diagnostics
**Reason**: Removed with `hactl diagnose`.
**Migration**: None.
