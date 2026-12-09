# Spec Delta

## MODIFIED Requirements

### Requirement: Config input
For `automation`, `script` and `scene`, `hactl apply <kind> <id>` SHALL require exactly one of `--file <path|->` or `--delete`, else fail with `usage_error` without connecting. `--file` SHALL hold one JSON object (`-` reads standard input); anything else, including YAML, or an object holding a redaction placeholder, fails with `usage_error` before connecting. Flags that belong to another kind, such as dashboard metadata flags, SHALL fail with `usage_error` before connecting.

#### Scenario: Conflicting file and delete flags
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json --delete`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: YAML file
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.yaml` and the file holds YAML
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Placeholder copied from output
- **WHEN** the file holds a value `REDACTED` copied from `hactl get automations` output
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Dashboard flag on an automation
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json --title Evening`
- **THEN** it fails with `usage_error` and opens no connection
