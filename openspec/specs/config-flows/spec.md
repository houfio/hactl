# config-flows Specification

## Purpose

Let humans and agents follow Home Assistant configuration and options flows by protocol shape, without a stored CLI session or integration-specific support lists.

## Requirements

### Requirement: Available interactions
`flow available` SHALL list every distinct HA-advertised handler in domain order without starting flows. Return JSON objects with `domain`, optional `name` and optional `type` (`helper` or `integration`) when known. Never infer domain-wide options or completion support. Apply the same protocol rules to built-ins, overrides and custom integrations without domain or branch lists.

#### Scenario: Custom handler without a loaded manifest
- **WHEN** HA advertises an unfamiliar domain only in the unfiltered inventory
- **THEN** list it even without a name or classification and permit an explicit start

#### Scenario: Entry-specific support
- **WHEN** two entries of one domain differ in `supportsOptions`
- **THEN** allow an options start only for the capable entry and reject the other with `conflict` before starting

#### Scenario: Missing dependency
- **WHEN** HA advertises a handler but refuses initialization because a dependency is unavailable
- **THEN** report `ha_error` with safe guidance, not a correctable form error or a fabricated reference

#### Scenario: Unadvertised handler
- **WHEN** `flow start` names a domain absent from HA's handler inventory
- **THEN** return `not_found` without initiating a flow

### Requirement: Native configuration steps
`flow start <domain>` SHALL start creation for an advertised handler. `flow options <entry-id>` SHALL require an existing entry with options. Return pending steps as `{ id, domain, type, step }` plus `fields` or `menuOptions`. Preserve required flags, selector constraints, sections, visibility, read-only status and permitted defaults and suggestions separately. Give `id` as `config:<flow_id>` or `options:<flow_id>` usable in the same HA context without local storage.

#### Scenario: Conditional integration form
- **WHEN** a Workday country selection returns a form with country-specific sections
- **THEN** expose the supported nested fields supplied by HA without submitting defaults or inventing a fixed country schema

#### Scenario: Different default and suggestion
- **WHEN** a numeric field defaults to zero but the options form suggests two
- **THEN** report both values without preselecting or submitting either

#### Scenario: Options unavailable
- **WHEN** requesting options for an entry without an options flow
- **THEN** return `conflict` without starting a different flow

### Requirement: Explicit progression
`flow show <ref>` SHALL request the current step. `flow submit <ref> --file <path|->` SHALL submit at most one JSON-compatible YAML or JSON mapping, with `-` for stdin. Accept `next_step_id` only for choices in the current menu. Treat input as the current form, not a patch. Reject unknown, hidden or read-only input. Never merge suggestions or defaults or advance automatically.

#### Scenario: Omitted threshold settings
- **WHEN** the user supplies a new upper bound and required input but omits a suggested lower bound and hysteresis
- **THEN** send only the supplied fields, allowing HA to clear the lower bound or reset hysteresis

#### Scenario: Menu to form
- **WHEN** HA adds a previously unknown menu choice and the user submits its ID
- **THEN** send that selection once and evaluate the returned step without submitting it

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

### Requirement: Time for approval on a device
Starting, showing and submitting SHALL wait up to 2 minutes for HA to answer each step, because HA cancels a step when the connection closes. Flow help SHALL say so.

#### Scenario: Approval on a device
- **WHEN** a submitted step waits for someone to accept a prompt on the device
- **THEN** keep the connection open and return the resulting step or entry
- **AND** if nobody does so in time, report `ha_error` with uncertainty and say that the step may have been waiting for approval

### Requirement: Protocol boundaries
hactl SHALL validate the current flow ID, namespace-specific handler and step shape before submission. Apply the same checks after every transition. Refuse external, progress, detected credential, identifiable reconfiguration, unsupported or malformed steps with `ha_error`. Give cancellation guidance for a known pending reference. If HA aborts, report a safe reason without suggesting resume or inferring success.

#### Scenario: Unverifiable options identity
- **WHEN** a resumed options handler cannot be resolved to a native entry with options
- **THEN** stop without submitting input or guessing an entry from a domain or title

#### Scenario: Invalid menu branch
- **WHEN** a supplied menu choice is absent from HA's current menu
- **THEN** reject it without forwarding the selection

#### Scenario: Unexpected authorization step
- **WHEN** a form or menu transitions to external authorization
- **THEN** do not follow the URL, print it or submit anything further

#### Scenario: Inspection finishes the flow
- **WHEN** fetching the current step before submission returns a terminal response
- **THEN** handle that response without sending the queued input

### Requirement: Bounded field output
hactl SHALL recursively check forms before rendering or submitting them. Reject the entire step for a secret marker or password selector even if only one signal is present. Project bounded structural metadata only. Never echo raw payloads, free-text defaults or suggestions, arbitrary placeholders, submitted values in diagnostics or raw server errors.

#### Scenario: Nested password field
- **WHEN** a nested section has a password selector without a secret marker or a marked secret with an ordinary selector
- **THEN** reject the step without printing its field values or submitting input

#### Scenario: Unmarked text suggestion
- **WHEN** an otherwise supported text field has a default and a suggestion
- **THEN** indicate their presence separately without exposing either value or filling it in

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
