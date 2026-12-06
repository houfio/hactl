# config-workflows Specification

## Purpose

Lets a person or AI agent inspect automations, scripts and scenes and apply changes to them safely with pre-flight reference validation, dry-run diffs, optimistic concurrency, automatic local backups, and read-back verification.

## ADDED Requirements

### Requirement: Read automations, scripts and scenes
`hactl get automations [id]`, `hactl get scripts [id]` and `hactl get scenes [id]` SHALL read the active context without SSH. Without an ID, print a sorted JSON array of summaries (`{ id, entity, name, state, lastTriggered, hash }`, absent fields omitted), following shared `--limit` and `--count` semantics. With an ID, print redacted `{ id, entity, hash, config }` or fail with `not_found`. `id` is the editor config ID; `entity` is the domain-qualified HA entity ID.

#### Scenario: Inspect one automation
- **GIVEN** automation `evening_lights` exists with entity `automation.evening_lights`
- **WHEN** the user runs `hactl get automations evening_lights`
- **THEN** it prints `id: "evening_lights"`, `entity: "automation.evening_lights"`, a SHA-256 `hash`, and the redacted `config`

#### Scenario: Unknown automation
- **WHEN** the user runs `hactl get automations nope`
- **THEN** it fails with `not_found` naming `nope`

### Requirement: Pre-flight reference validation
`hactl apply <kind> <id> --file <path|->` SHALL validate every literal `entity_id`, `area_id`, `device_id`, `floor_id`, `label_id` and `action`/`service` reference in the config against live registries and services, skipping Jinja templates (`{{` or `{%`). On real writes (without `--dry-run`), unknown references SHALL fail with `not_found` naming the reference without modifying HA unless `--allow-unknown-refs` is passed.

#### Scenario: Hallucinated entity id rejected
- **GIVEN** `light.nonexistent` does not exist on the active instance
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json` referencing `light.nonexistent`
- **THEN** it fails with `not_found` naming `light.nonexistent`, and HA is not modified

#### Scenario: Template reference skipped
- **GIVEN** an automation action uses `entity_id: "{{ trigger.entity_id }}"`
- **WHEN** the user runs `hactl apply automation dynamic --file auto.json`
- **THEN** the template string is not treated as an unknown entity id

### Requirement: Dry-run preview and delete mode
`hactl apply <kind> <id>` SHALL require exactly one of `--file <path|->` or `--delete` (else `usage_error` without connecting). With `--dry-run`, it SHALL NOT modify HA or write a backup, and SHALL exit 0 printing redacted `{ operation, kind, id, currentHash, nextHash, diff, issues }` (`create`, `update`, `delete`, `noop`), reporting unknown references in `issues`. With `--delete` (no `--dry-run`), it backs up and calls `DELETE /api/config/<kind>/config/<id>`.

#### Scenario: Preview an update with unknown ref
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json --dry-run`
- **THEN** it exits 0 printing the redacted `diff`, `currentHash`, `nextHash`, and any `issues`, and HA is unchanged

#### Scenario: Conflicting file and delete flags
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json --delete`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Optimistic concurrency with `--if-hash`
When `--if-hash <sha256>` is passed to `hactl apply`, it SHALL compare `<sha256>` against the live config's canonical SHA-256 hash before writing or deleting. If they differ (or the resource does not exist), `apply` SHALL fail with the new stable error code `conflict` (added to `src/errors.ts` and root `--help`) without modifying HA or creating a backup. This is a client-side pre-read check; HA's REST config API does not provide atomic `If-Match` locking.

#### Scenario: Concurrent edit detected
- **GIVEN** `automation` `evening_lights` was modified in the HA UI since its hash was read
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json --if-hash <old-hash>`
- **THEN** it fails with `conflict` and HA is unchanged

### Requirement: YAML-defined IDs are not shadowed
HA accepts a write to an ID it has no editor-managed config for, even when a YAML-defined resource of that kind already uses the ID, and then stores a second definition with the same ID. When no editor-managed config exists for `<id>` but a live entity of that kind carries `<id>` as its config ID, `hactl apply` (including `--dry-run`) SHALL fail with `conflict` naming that entity, without modifying HA or writing a backup.

#### Scenario: YAML automation with the same ID
- **GIVEN** automation `hall_motion` is defined in YAML and has no editor-managed config
- **WHEN** the user runs `hactl apply automation hall_motion --file auto.json`
- **THEN** it fails with `conflict` naming `automation.hall_motion`, and HA is unchanged

### Requirement: Automatic backup and read-back verification
Before updating or deleting an existing resource, `hactl apply` SHALL atomically write a local backup `{ backupId, context, url, kind, id, createdAt, config }` under `$XDG_STATE_HOME/hactl/backups/<backup-id>.json` (or `~/.local/state/hactl/backups/`) with file mode `0600` and dir mode `0700`. After writing to HA, it SHALL read back to verify persistence and print `{ operation, kind, id, hash, backupId, verified: true }` (`backupId` omitted on `create`).

#### Scenario: Verified update with backup
- **GIVEN** `automation` `evening_lights` exists
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json`
- **THEN** a backup file is written with mode `0600`, HA is updated, the saved config is read back, and stdout prints `{ "operation": "update", "kind": "automation", "id": "evening_lights", "hash": "...", "backupId": "...", "verified": true }`

### Requirement: Rollback from local backup
`hactl rollback <backup-id>` SHALL read the local backup, verify both its `context` name and normalized instance `url` match the active context, and restore the saved config with read-back verification. It SHALL support `--dry-run`, fail with `not_found` if `<backup-id>` does not exist, and fail with `usage_error` without connecting if `context` or `url` mismatches.

#### Scenario: Rollback restores previous config
- **GIVEN** backup `b-1` was created for `evening_lights` on the active context and URL
- **WHEN** the user runs `hactl rollback b-1`
- **THEN** `evening_lights` is restored to its backed-up config and stdout prints `{ "operation": "rollback", "kind": "automation", "id": "evening_lights", "hash": "...", "verified": true }`

#### Scenario: Cross-context or URL-mismatch rollback rejected
- **GIVEN** backup `b-1` was created on `home-a` (`https://a.example`) and `home-a` now points to `https://b.example`
- **WHEN** the user runs `hactl rollback b-1`
- **THEN** it fails with `usage_error` naming the mismatch and makes no network call

### Requirement: Self-describing help
The three config `get` commands, `apply` and `rollback` SHALL document their arguments, flags, outputs and whether they mutate HA. Where applicable, help SHALL explain pre-flight validation, the client-side `--if-hash` check, `conflict`, backups and read-back. Config `get` help SHALL explain that `related` and, for automations and scripts once available, `traces` take the returned `entity` value, not the config `id`.

#### Scenario: Help
- **WHEN** the user runs `hactl apply --help`
- **THEN** it documents `--file`, `--delete`, `--dry-run`, `--if-hash`, `--allow-unknown-refs`, `conflict`, backup location, and that it modifies the instance

#### Scenario: Follow an automation's relationships
- **WHEN** the user runs `hactl get automations --help`
- **THEN** it distinguishes the config `id` from the `entity` value to pass to `hactl related automation`
