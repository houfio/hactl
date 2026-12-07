# Spec Delta

## MODIFIED Requirements

### Requirement: Everything from the instance is redacted
Every value any hactl command prints, or writes to a file it is asked to write such as a snapshot, that comes from the instance or its host SHALL be redacted, including error messages and hints carrying its text. A hidden part is replaced by `REDACTED`. There SHALL be no way to turn this off. Entity, device, area and service ids are never redacted, except where rendered text holds a secret value within one. State-folder recovery data is the only unredacted copy.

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
Private recovery data in the state folder, such as the backups `apply` writes for `rollback`, holds raw pre-edit content so it can be restored exactly, and is never printed unredacted. If that content contains the active token literally, the command SHALL refuse to write it or change the instance, failing with `ha_error`.

#### Scenario: Active token refused in backup
- **GIVEN** an existing automation config literally contains the active `hactl` bearer token
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json`
- **THEN** it fails with `ha_error`, writes no backup file, and does not modify HA

#### Scenario: Active token refused in a dashboard backup
- **GIVEN** a dashboard body literally contains the active `hactl` bearer token
- **WHEN** the user applies a change to that dashboard
- **THEN** it fails with `ha_error`, writes no backup file, and does not save the dashboard
