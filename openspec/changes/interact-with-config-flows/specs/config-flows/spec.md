# Spec Delta

## Purpose

Let humans and agents configure reviewed Home Assistant helpers one native form or menu at a time without a stored CLI session.

## ADDED Requirements

### Requirement: Available interactions
`flow available` SHALL list supported helper handlers advertised by HA as a domain-sorted JSON array with `domain` and available `name`, without starting flows. Support `threshold`, `utility_meter`, `derivative`, `integration` and only the sensor branches of `template` and `group`. Reject unsupported starts before submission. Configured helpers remain under `get helpers`.

#### Scenario: Unreviewed handler
- **WHEN** HA offers an OTP helper
- **THEN** exclude it and reject `flow start otp` with `usage_error` before starting a flow

### Requirement: Native configuration steps
`flow start <domain>` SHALL start creation. `flow options <entry-id>` SHALL require an existing supported entry with options. Return pending steps as `{ id, domain, type, step }` plus `fields` for forms or supported `menuOptions` for menus. Preserve required flags, selectors, defaults and suggestions separately. Give `id` as `config:<flow_id>` or `options:<flow_id>` usable in the same HA context without local storage.

#### Scenario: Different default and suggestion
- **WHEN** the method defaults to trapezoidal but the options form suggests left
- **THEN** report both values without preselecting or submitting either

#### Scenario: Options unavailable
- **WHEN** requesting options for an entry without an options flow
- **THEN** return `conflict` without starting a different flow

### Requirement: Explicit progression
`flow show <ref>` SHALL request the current step. `flow submit <ref> --file <path|->` SHALL send exactly one JSON-compatible YAML or JSON mapping, with `-` for stdin. Accept `next_step_id` for supported menu choices. Return the next step or a terminal `{ type, domain, configEntry }` with available title, `created` for creation or `updated` for options. Never equate completion with a loaded integration.

#### Scenario: Menu to form
- **WHEN** submitting `next_step_id: sensor` to a template menu
- **THEN** return its sensor form without submitting that form or exposing unreviewed choices

#### Scenario: Options completion
- **WHEN** HA reports `create_entry` for an options update without a new entry
- **THEN** return `updated` with the original entry ID for inspection via `get integrations`

### Requirement: Failure and cancellation
`flow abort <ref>` SHALL cancel the named pending interaction and return `{ id, type: "aborted" }`. Malformed references or input fail `usage_error` offline; expired references fail `not_found`. Rejected fields from HTTP 400 or a form with errors SHALL fail `config_invalid` with empty stdout, useful field errors and the resumable reference on stderr. Never retry a mutation automatically.

#### Scenario: Correct input
- **WHEN** HA returns a form requiring an upper or lower bound
- **THEN** keep the flow open for a corrected submission and do not echo the submitted values

#### Scenario: Lost completion
- **WHEN** a submitted create might have succeeded but its reply was lost
- **THEN** report `ha_error` with uncertainty and direct the caller to inspect `get helpers` before starting again

### Requirement: Reviewed responses only
Every continuation SHALL verify the handler and step against the supported scope before submitting input. Refuse external, credential, unrecognized or sensitive steps with `ha_error` and safe recovery instructions. Never emit raw completion payloads, credentials or unreviewed suggestions. If HA aborts, report the safe reason without suggesting resume.

#### Scenario: Unexpected authorization step
- **WHEN** a supported interaction unexpectedly requests external authorization
- **THEN** do not follow the URL, print it or submit anything further
