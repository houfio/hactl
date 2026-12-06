# Spec Delta

## MODIFIED Requirements

### Requirement: Everything from the instance is redacted
Instance or host data emitted to stdout, stderr or files SHALL pass shared redaction, including errors and hints. Hidden parts are replaced by `REDACTED`, without an opt-out. Entity, device, area and service IDs are preserved except when rendered text embeds a secret in one. Private standalone apply backups and sync preimages are the only persisted exceptions. Sync exports SHALL be written only if redaction leaves them unchanged.

#### Scenario: Error message
- **WHEN** HA rejects a call with a message containing `https://u:p@host/`
- **THEN** the `ha_error` message shows `https://REDACTED@host/`

#### Scenario: State
- **WHEN** an entity's state is a URL with `?token=abc`
- **THEN** `get entities`, `call` and `search` print it with `?token=REDACTED`

#### Scenario: Id naming a credential
- **WHEN** the user runs `hactl get entities lock.secret_door`
- **THEN** its `id` is printed unchanged

#### Scenario: Integration reason
- **GIVEN** a config entry's `reason` contains `https://u:hunter2@broker.example/`
- **WHEN** the user runs `hactl diagnose --integration mqtt`
- **THEN** the printed `reason` shows `https://REDACTED@broker.example/`

#### Scenario: Automation config
- **GIVEN** an automation config contains a webhook URL with `?token=abc`
- **WHEN** the user runs `hactl get automations evening_lights`
- **THEN** stdout shows `?token=REDACTED`

#### Scenario: Trace variable
- **WHEN** a trace step's variables hold `api_key: "abc"`
- **THEN** `hactl traces` prints it as `api_key: "REDACTED"`

#### Scenario: Snapshot file
- **GIVEN** `camera.door` has attribute `access_token: "secret123"`
- **WHEN** the user runs `hactl snapshot --attributes --out /tmp/s.json`
- **THEN** `/tmp/s.json` stores `access_token: "REDACTED"`

### Requirement: Backups exclude the active token
Standalone apply backups and sync preimages hold raw pre-edit config in their respective private state folders and SHALL NOT be printed unredacted. If the pre-edit config contains the active token literally, the affected operation SHALL fail with `ha_error` before writing the preimage or changing that config. Sync SHALL NOT expose its preimages through standalone rollback or journal inspection.

#### Scenario: Active token refused in backup
- **GIVEN** an existing automation config literally contains the active hactl bearer token
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json`
- **THEN** it fails with `ha_error`, writes no backup file, and does not modify HA

#### Scenario: Active token refused in sync preimage
- **WHEN** an approved sync operation would back up a config containing the active token
- **THEN** it writes neither that preimage nor the HA change, and records failure without the token

## ADDED Requirements

### Requirement: Sync review is not a deployable export
Sync review, journals and errors SHALL use shared redaction. Adopt and pull SHALL write a deployable body and accept its baseline only when shared redaction would leave the body unchanged. This rule SHALL NOT be presented as a guarantee that the export is safe to commit. Sync apply SHALL reject redaction placeholders in a desired body and SHALL NOT submit redacted review data to HA.

#### Scenario: Export includes a recognized credential
- **WHEN** adopt or pull encounters a config that shared redaction would alter
- **THEN** review output is redacted and neither a deployable body nor a baseline is written

#### Scenario: Redacted value is used as input
- **WHEN** a desired config contains a redaction placeholder copied from review output
- **THEN** sync rejects the config and does not write it to HA
