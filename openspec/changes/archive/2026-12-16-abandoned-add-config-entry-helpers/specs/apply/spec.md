# Config-entry helper writes

## MODIFIED Requirements

### Requirement: Helpers
For `helper`, `<id>` SHALL be `<domain>.<id>`. Storage domains `input_boolean`, `input_button`, `input_datetime`, `input_number`, `input_select`, `input_text`, `counter`, `timer` and `schedule` take stored settings without `id`. YAML-defined helpers fail `conflict`; a storage create yielding another ID fails `ha_error` naming the created ID. Config-entry helpers follow the explicit creation rules below.

#### Scenario: Create a helper
- **WHEN** running `hactl apply helper input_boolean.guest_mode --file guest.yaml` and no such helper exists
- **THEN** it creates `input_boolean.guest_mode` and verifies it

#### Scenario: Unsupported domain
- **WHEN** running `hactl apply helper sensor.x --file x.yaml`
- **THEN** it fails with `usage_error` and opens no connection

## ADDED Requirements

### Requirement: Config-entry helper writes
`apply helper` SHALL create UI utility meters and derivatives only with `<domain>.new` and update only by `<domain>.<entry_id>`. Reject `--delete` for these domains. A successful create returns the verified assigned helper ID. Use complete documents, not patches. Reads, previews and no-ops SHALL NOT start flows. Help SHALL explain IDs, prerequisites, immutable fields and creation followed by pull.

#### Scenario: Explicit creation
- **WHEN** creating a utility meter using `utility_meter.new` with a valid full document
- **THEN** preview reports a create without a predicted entity ID; execution verifies the assigned entry and prints its reusable ID

#### Scenario: Wrong target
- **WHEN** the specified entry ID is missing or belongs to a different domain
- **THEN** fail `not_found` without starting a flow or creating a replacement

#### Scenario: Lost create response
- **WHEN** a submitted create has an uncertain outcome
- **THEN** report uncertainty and direct the user to inspect `get helpers` before retrying; never submit a second create automatically

### Requirement: Complete helper options
Documents SHALL match the supported configuration schema. Require `name` and `source`, plus `cycle` and `periodically_resetting` for meters or `time_window` for derivatives. Validate literal sources with the existing reference policy. Reject malformed input and unknown keys. Before writing, reject immutable differences and resets the API cannot express with `conflict`. Verify all normalized options, including creation-only fields.

#### Scenario: Change a meter source
- **WHEN** a meter document changes `source` and omits a previously true `always_available`
- **THEN** preview both changes and verify the new source and default false value after execution

#### Scenario: Immutable change
- **WHEN** a meter's cycle changes or a document omits its nonempty tariffs, implying empty tariffs
- **THEN** name the creation-only difference and refuse without deleting or recreating the entry

#### Scenario: Derivative defaults
- **WHEN** a derivative document omits `round` and `unit_time`
- **THEN** target the defaults 2 and `h`, not the previous settings
