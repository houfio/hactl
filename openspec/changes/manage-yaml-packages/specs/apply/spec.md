# Spec Delta

## ADDED Requirements

### Requirement: Source file input and preview
Package files SHALL be bounded UTF-8 YAML with one mapping, no duplicate keys and no local resolution of HA tags. Permit `!secret` and HA include references as source. Reject malformed input with `usage_error` before connecting. For package previews and guards, replace canonical JSON hashes with SHA-256 of raw bytes and path-value diffs with size and hash metadata for present sides. Never claim HA validated a candidate.

#### Scenario: Source-only edit
- **WHEN** a comment changes above a `!secret` reference
- **THEN** preview an update without resolving the secret, displaying source contents or staging any files

## MODIFIED Requirements

### Requirement: File input
Except for package source, `--file` SHALL hold one YAML 1.2 or JSON mapping of JSON-compatible values; `-` reads standard input. Duplicate keys, custom tags such as `!include` or `!secret`, non-JSON values, a non-mapping document and input over the documented size and nesting bounds SHALL fail with `usage_error` before connecting.

#### Scenario: YAML automation
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml` with a YAML mapping
- **THEN** the automation is written from that mapping

#### Scenario: Secret tag
- **WHEN** the file holds `password: !secret mqtt`
- **THEN** it fails with `usage_error` and opens no connection
