# Spec Delta

## ADDED Requirements

### Requirement: Snapshot and diff outputs and files are redacted
Every snapshot written to stdout or `--out <path>` and every diff printed by `hactl diff` SHALL be redacted under the shared redaction rules before writing, with no way to turn redaction off.

#### Scenario: Redacted snapshot file
- **GIVEN** `camera.door` has attribute `access_token: "secret123"`
- **WHEN** the user runs `hactl snapshot --attributes --out /tmp/s.json`
- **THEN** `/tmp/s.json` stores `access_token: "REDACTED"`
