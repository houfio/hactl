## MODIFIED Requirements

### Requirement: Terminal identity
At any step hactl SHALL distinguish creation from options completion by verified flow namespace. Return `{ type, domain, configEntry }`, `created` for creation or `updated` for options. Never equate completion with a loaded integration, follow a chained interaction or report an unverified identity.

#### Scenario: Immediate completion
- **WHEN** a start returns a completed creation instead of a form
- **THEN** report the assigned entry ID without requesting another step

#### Scenario: Options completion
- **WHEN** HA reports `create_entry` for an options update without a new entry
- **THEN** return `updated` with the original entry ID for inspection via `get integration`

### Requirement: Failure and cancellation
`flow abort <ref>` SHALL cancel the named pending interaction and return `{ id, type: "aborted" }`. Malformed references or input fail `usage_error` offline; expired references fail `not_found`. Rejected fields from HTTP 400 or a form with errors SHALL fail `config_invalid` with empty stdout, useful field errors and the resumable reference on stderr. Never retry a mutation automatically.

#### Scenario: Correct input
- **WHEN** HA returns a form requiring an upper or lower bound
- **THEN** keep the flow open for a corrected submission and do not echo the submitted values

#### Scenario: Lost completion
- **WHEN** a submitted create might have succeeded but its reply was lost
- **THEN** report `ha_error` with uncertainty and direct the caller to inspect `get integration` or `get helper` before starting again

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
- **THEN** direct users to inspect the original ID with `get integration`, distinguish completion from runtime health and warn against blind retries

#### Scenario: Start from an existing helper
- **WHEN** following help from `get helper` to `flow options`
- **THEN** the examples use the native config entry ID, not the helper ID or one of its generated entity IDs

#### Scenario: No simulated preview
- **WHEN** supplying `--dry-run` to `flow submit`
- **THEN** report `usage_error` before connecting
