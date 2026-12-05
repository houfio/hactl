# config-workflows Specification

## Purpose

Lets a person or AI agent inspect automations, scripts and scenes and apply changes to them safely with pre-flight reference validation, dry-run diffs, optimistic concurrency, automatic local backups, and read-back verification.

## ADDED Requirements

### Requirement: Read automations, scripts and scenes
`hactl get automations [id]`, `hactl get scripts [id]` and `hactl get scenes [id]` SHALL read from the active context without SSH. Without `<id>`, each SHALL print a JSON array of summaries (`{ id, entity, name, state, lastTriggered, hash }`, omitting absent fields, sorted by `id`). With `<id>`, each SHALL print `{ id, entity, hash, config }` with the redacted configuration object. An unknown `<id>` SHALL fail with `not_found`.

#### Scenario: Inspect one automation
- **GIVEN** automation `evening_lights` exists with entity `automation.evening_lights`
- **WHEN** the user runs `hactl get automations evening_lights`
- **THEN** it prints `id: "evening_lights"`, `entity: "automation.evening_lights"`, a SHA-256 `hash`, and the redacted `config`

#### Scenario: Unknown automation
- **WHEN** the user runs `hactl get automations nope`
- **THEN** it fails with `not_found` naming `nope`

### Requirement: Pre-flight reference validation
Before writing (and during `--dry-run`), `hactl apply <kind> <id> --file <path|->` SHALL check every `entity_id`, `area_id`, `device_id`, `floor_id`, `label_id` and `action`/`service` reference in the config against live registries and services, skipping Jinja templates (`{{` or `{%`). Unknown references SHALL fail with `ha_error` without modifying HA unless `--allow-unknown-refs` is passed.

#### Scenario: Hallucinated entity id rejected
- **GIVEN** `light.nonexistent` does not exist on the active instance
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json` referencing `light.nonexistent`
- **THEN** it fails with `ha_error` naming `light.nonexistent`, and HA is not modified

#### Scenario: Template reference skipped
- **GIVEN** an automation action uses `entity_id: "{{ trigger.entity_id }}"`
- **WHEN** the user runs `hactl apply automation dynamic --file auto.json`
- **THEN** the template string is not treated as an unknown entity id

### Requirement: Dry-run preview
With `--dry-run`, `hactl apply` SHALL NOT modify Home Assistant or write a backup. It SHALL print `{ operation, kind, id, currentHash, nextHash, diff, issues }` (redacted), where `operation` is `create`, `update`, `delete` or `noop`, and `issues` lists any unknown references found.

#### Scenario: Preview an update
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json --dry-run`
- **THEN** it prints the redacted field-level `diff`, `currentHash`, `nextHash`, and `issues`, and HA is unchanged

### Requirement: Optimistic concurrency with `--if-hash`
When `--if-hash <sha256>` is passed to `hactl apply`, it SHALL compare `<sha256>` against the live config's canonical SHA-256 hash before writing or deleting. If they differ (or the resource does not exist), `apply` SHALL fail with `conflict` without modifying HA or creating a backup.

#### Scenario: Concurrent edit detected
- **GIVEN** `automation` `evening_lights` was modified in the HA UI since its hash was read
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json --if-hash <old-hash>`
- **THEN** it fails with `conflict` and HA is unchanged

### Requirement: Automatic backup and read-back verification
Before updating or deleting an existing resource, `hactl apply` SHALL atomically write a local backup under `$XDG_STATE_HOME/hactl/backups/<backup-id>.json` (or `~/.local/state/hactl/backups/`) with file mode `0600` and directory mode `0700`. After writing to HA, it SHALL read the resource back from HA to verify persistence and print `{ operation, kind, id, hash, backupId, verified: true }` (omitting `backupId` on `create`).

#### Scenario: Verified update with backup
- **GIVEN** `automation` `evening_lights` exists
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json`
- **THEN** a backup file is written with mode `0600`, HA is updated, the saved config is read back, and stdout prints `{ "operation": "update", "kind": "automation", "id": "evening_lights", "hash": "...", "backupId": "...", "verified": true }`

### Requirement: Rollback from local backup
`hactl rollback <backup-id>` SHALL read the local backup, verify it belongs to the active context, and restore the saved configuration (re-creating or updating it in HA) with read-back verification. It SHALL support `--dry-run` and fail with `not_found` if `<backup-id>` does not exist or `usage_error` if the backup belongs to a different context.

#### Scenario: Rollback restores previous config
- **GIVEN** backup `b-1` was created for `evening_lights` on the active context
- **WHEN** the user runs `hactl rollback b-1`
- **THEN** `evening_lights` is restored to its backed-up config and stdout prints `{ "operation": "rollback", "kind": "automation", "id": "evening_lights", "hash": "...", "verified": true }`

#### Scenario: Cross-context rollback rejected
- **GIVEN** backup `b-1` was created on context `home-a` and `home-b` is active
- **WHEN** the user runs `hactl rollback b-1`
- **THEN** it fails with `usage_error` naming `home-a` and makes no network call

### Requirement: Self-describing help
`hactl get automations --help`, `hactl get scripts --help`, `hactl get scenes --help`, `hactl apply --help` and `hactl rollback --help` SHALL document all arguments, flags, pre-flight validation, `--if-hash`, backup paths, read-back verification, and which commands mutate the instance.

#### Scenario: Help
- **WHEN** the user runs `hactl apply --help`
- **THEN** it documents `--file`, `--delete`, `--dry-run`, `--if-hash`, `--allow-unknown-refs`, backup location, and that it modifies the instance
