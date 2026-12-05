# Spec Delta

## MODIFIED Requirements

### Requirement: Everything from the instance is redacted
Every value hactl prints that comes from the instance or its host SHALL be redacted: `get`, `snapshot` (including `--out` files), `diff` and `call` output, log lines, rendered templates and their warnings, and error messages and hints carrying their text. A hidden part is replaced by `REDACTED`. There SHALL be no way to turn this off. Entity, device, area and service ids are never redacted, except where rendered text holds a secret value within one.

#### Scenario: Error message
- **WHEN** HA rejects a call with a message containing `https://u:p@host/`
- **THEN** the `ha_error` message shows `https://REDACTED@host/`

#### Scenario: State
- **WHEN** an entity's state is a URL with `?token=abc`
- **THEN** `get entities` and `call` print it with `?token=REDACTED`

#### Scenario: Id naming a credential
- **WHEN** the user runs `hactl get entities lock.secret_door`
- **THEN** its `id` is printed unchanged

#### Scenario: Snapshot file redaction
- **GIVEN** `input_text.alarm` has `mode: password` and state `hunter2`
- **WHEN** the user runs `hactl snapshot --out /tmp/before.json`
- **THEN** `/tmp/before.json` stores `REDACTED` for `input_text.alarm`'s state and never contains `hunter2`
