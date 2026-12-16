# Spec Delta

## ADDED Requirements

### Requirement: Configuration flow navigation
Root help SHALL classify `flow available` as read-only and other flow commands as stateful without `--dry-run`. Flow help SHALL show a complete form example, admin permissions, references, expiration, input, results, errors and cancellation. Explain that inspecting a flow can advance it and that creating twice can duplicate entries. Helper help SHALL link to `flow available` and `flow options <entry-id>` where supported.

#### Scenario: Start from an existing helper
- **WHEN** following help from `get helpers` to `flow options`
- **THEN** the examples use the native config entry ID, not the helper ID or one of its generated entity IDs

#### Scenario: No simulated preview
- **WHEN** supplying `--dry-run` to `flow submit`
- **THEN** report `usage_error` before connecting
