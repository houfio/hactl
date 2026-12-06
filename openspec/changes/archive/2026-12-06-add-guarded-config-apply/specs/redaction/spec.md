# Spec Delta

## ADDED Requirements

### Requirement: Config workflow outputs are redacted and backups exclude the active token
`hactl get automations|scripts|scenes`, `hactl apply` and `hactl rollback` SHALL redact all instance-derived values printed to stdout or stderr under the shared redaction rules. Local backup files under `$XDG_STATE_HOME/hactl/backups/` store the raw pre-edit config with mode `0600` for lossless rollback and are never printed unredacted; if a pre-edit config contains the active `hactl` token literally, `apply` SHALL refuse to write the backup or mutate HA, failing with `ha_error`.

#### Scenario: Redacted automation config output
- **GIVEN** an automation config contains a webhook URL with `?token=abc`
- **WHEN** the user runs `hactl get automations evening_lights`
- **THEN** stdout shows `?token=REDACTED`

#### Scenario: Active token refused in backup
- **GIVEN** an existing automation config literally contains the active `hactl` bearer token
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json`
- **THEN** it fails with `ha_error`, writes no backup file, and does not modify HA
