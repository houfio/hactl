# Spec Delta

## ADDED Requirements

### Requirement: Configuration flow navigation
Root help SHALL classify `flow available` as read-only and other flow commands as stateful without `--dry-run`. Flow help SHALL document protocol limits, admin permissions, references, expiration, input, results, errors and cancellation. Explain that starting can immediately create an entry, inspecting can advance a flow, and retrying can duplicate entries. Helper and integration help SHALL link to `flow available` and `flow options <entry-id>`.

#### Scenario: Discovery is not a compatibility promise
- **WHEN** reading `flow available --help`
- **THEN** explain that HA advertises handlers including custom integrations, options depend on the installed entry, and unsupported steps may occur later

#### Scenario: Sensitive or unsupported step
- **WHEN** reading flow help
- **THEN** explain withheld text values, incomplete sensitivity metadata, why not to supply credentials, and how to cancel a pending step without following external links

#### Scenario: Submit a complete form
- **WHEN** reading `flow submit --help`
- **THEN** show a complete form example, distinguish defaults from suggestions and warn that omitted fields can clear or reset settings rather than retain them

#### Scenario: Verify an integration update
- **WHEN** following help for a completed or uncertain options submission
- **THEN** direct users to inspect the original ID with `get integrations`, distinguish completion from runtime health and warn against blind retries

#### Scenario: Start from an existing helper
- **WHEN** following help from `get helpers` to `flow options`
- **THEN** the examples use the native config entry ID, not the helper ID or one of its generated entity IDs

#### Scenario: No simulated preview
- **WHEN** supplying `--dry-run` to `flow submit`
- **THEN** report `usage_error` before connecting
