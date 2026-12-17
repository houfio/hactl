# Spec Delta

## MODIFIED Requirements

### Requirement: Separate resource verbs
`apply <kind> <id>` SHALL require `--file <path|->` for automation, script, scene, helper, dashboard, area, floor, label, entity and device, or `--dir <path>` for component. Energy takes a file and no ID. `delete <kind> <id>` SHALL accept these collection kinds except device, plus integration. Delete takes only `--dry-run`, `--if-hash` and preview-only `--references`. Unsupported kinds, ID counts and input combinations SHALL fail `usage_error` offline.

#### Scenario: No legacy route
- **WHEN** using `apply integration`, any `apply --delete`, or `delete helper input_boolean.guest --file -`
- **THEN** fail before connecting or reading stdin

#### Scenario: Both input and delete
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml --delete`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Delete a device
- **WHEN** running `hactl delete device 8f3c`
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: No reset command
- **WHEN** running `delete energy` or supplying an ID to `apply energy`
- **THEN** reject before connecting

#### Scenario: Guarded deletion
- **WHEN** a target changes after `delete automation evening --dry-run` and the old hash is supplied to `delete automation evening --if-hash <hash>`
- **THEN** fail with `conflict` without removing it; an unguarded delete of an absent item fails with `not_found`

## ADDED Requirements

### Requirement: Direct impact previews
`delete` and `apply entity` SHALL accept `--references` only with `--dry-run`. Append `impact` using [projected evidence](../discovery/spec.md#requirement-projected-reference-evidence) for deletions and actual entity ID changes. Inspect deployed consumers, excluding removed documents. Preserve the existing preview object, guards, issues and exit behavior. Findings are advisory; required read failures abort. Help SHALL describe scope, costs and limitations.

#### Scenario: Rename rather than change metadata
- **WHEN** previewing an entity rename with `--references`
- **THEN** inspect the old ID and retain the warning that references are not rewritten; a metadata-only edit adds no impact and performs no additional scan

#### Scenario: Remove an integration
- **WHEN** an integration deletion preview identifies owned entities, removed devices and merely unlinked devices
- **THEN** inspect references to the removed identities only, preserving the original deletion diff

#### Scenario: No accidental opt-in
- **WHEN** using `--references` without `--dry-run` or on another apply kind
- **THEN** reject with `usage_error` before reading input or contacting HA; without `--references` do not scan or add impact
