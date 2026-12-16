## MODIFIED Requirements

### Requirement: Input validation
Malformed arguments, flags and flag combinations SHALL fail with `usage_error` before opening any connection or SSH session. The count flags (`--limit`, `--lines` and `watch --count`) SHALL accept only decimal digits forming an integer from 1 through `Number.MAX_SAFE_INTEGER`. A flag SHALL be accepted at most once unless documented as repeatable. Boolean switches SHALL take no value and only explicitly supported negative forms such as `ctx set --no-ssh` SHALL be accepted.

#### Scenario: Bad flag combination
- **WHEN** a command is run with mutually exclusive flags
- **THEN** it fails with `usage_error` and opens no connection or SSH session

#### Scenario: Invalid count
- **WHEN** a count flag is given `0`, a negative number or non-digit text
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Duplicate write input
- **WHEN** an apply invocation includes two `--file` options
- **THEN** it fails with `usage_error` instead of choosing either document

#### Scenario: Explicit switches
- **WHEN** a user supplies `--dry-run=false` or `get entities --no-count`
- **THEN** it fails with `usage_error` rather than interpreting the switch as disabled
