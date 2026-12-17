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
