# config-workflows Specification

## Purpose

Lets a person or AI agent inspect automations, scripts and scenes and apply changes to them safely with pre-flight reference validation, dry-run diffs, optimistic concurrency, automatic local backups, and read-back verification.

## Requirements

### Requirement: Read automations, scripts and scenes
`hactl get automations [id]`, `hactl get scripts [id]` and `hactl get scenes [id]` SHALL read the active context without SSH. Lists contain `{ id, entity, name, state, lastTriggered, hash }` summaries sorted by `entity`, omitting absent fields and honoring `--limit` and `--count`. For an editor config ID, print that summary plus the redacted `config`, or fail with `not_found` if the config is absent. Omit the entity fields if no live entity matches.

#### Scenario: Stored config without a live entity
- **GIVEN** the editor API returns a config for script `example` and there is no matching live entity
- **WHEN** the user runs `hactl get scripts example`
- **THEN** it prints the redacted config, ID and hash without the entity fields

#### Scenario: YAML-defined automation in the list
- **GIVEN** automation `automation.hall_motion` is defined in YAML with ID `hall_motion`
- **WHEN** the user runs `hactl get automations`
- **THEN** its summary has `id` and `entity` but no `hash`, as it has no editor-managed config

#### Scenario: Inspect one automation
- **GIVEN** automation `evening_lights` exists with entity `automation.evening_lights` in state `on`
- **WHEN** the user runs `hactl get automations evening_lights`
- **THEN** it prints `id: "evening_lights"`, `entity: "automation.evening_lights"`, the entity's `name`, `state` and `lastTriggered`, a SHA-256 `hash`, and the redacted `config`

#### Scenario: Unknown automation
- **WHEN** the user runs `hactl get automations nope`
- **THEN** it fails with `not_found` naming `nope`

#### Scenario: Follow an automation's relationships
- **WHEN** the user runs `hactl get automations --help`
- **THEN** it explains that `related` and `traces` take the returned `entity` value, not the config `id`

### Requirement: Pre-flight reference validation
`hactl apply <kind> <id> --file <path|->` SHALL validate every literal `entity_id`, `area_id`, `device_id`, `floor_id`, `label_id` and `action`/`service` reference in the config against live registries and services, skipping Jinja templates (`{{` or `{%`) and the `entity_id` values `all` and `none`. On real writes (without `--dry-run`), unknown references SHALL fail with `not_found` naming the reference without modifying HA unless `--allow-unknown-refs` is passed.

#### Scenario: Hallucinated entity id rejected
- **GIVEN** `light.nonexistent` does not exist on the active instance
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json` referencing `light.nonexistent`
- **THEN** it fails with `not_found` naming `light.nonexistent`, and HA is not modified

#### Scenario: Template reference skipped
- **GIVEN** an automation action uses `entity_id: "{{ trigger.entity_id }}"`
- **WHEN** the user runs `hactl apply automation dynamic --file auto.json`
- **THEN** the template string is not treated as an unknown entity id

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

### Requirement: Dry-run preview
With `--dry-run`, `hactl apply` SHALL NOT modify HA or write a backup, and SHALL exit 0 printing redacted `{ operation, kind, id, currentHash, nextHash, diff, issues }` (`create`, `update`, `delete`, `noop`), reporting unknown references in `issues`.

#### Scenario: Preview an update with unknown ref
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json --dry-run`
- **THEN** it exits 0 printing the redacted `diff`, `currentHash`, `nextHash`, and any `issues`, and HA is unchanged

### Requirement: Delete and no-op
With `--delete` (no `--dry-run`), `hactl apply` SHALL back up the config, call `DELETE /api/config/<kind>/config/<id>` and verify the config is gone. A missing editor-managed config SHALL fail with `not_found` in delete mode, even with `--if-hash` or `--dry-run`. A submitted config that matches the stored one is a `noop`: nothing is written, no backup is made, and it prints `{ operation: "noop", kind, id, hash, verified: true }`.

#### Scenario: Unchanged config
- **GIVEN** `evening_lights` is stored exactly as `auto.json` describes it
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json`
- **THEN** it prints `operation: "noop"`, writes nothing to HA and writes no backup

### Requirement: Optimistic concurrency with `--if-hash`
With `--if-hash <sha256>`, `hactl apply` SHALL compare the supplied hash to the live config's canonical SHA-256 before writing or deleting. A mismatch for an existing config or an absent config in file mode SHALL fail with `conflict`. An absent config in delete mode SHALL fail with `not_found`. Both failures leave HA and backups unchanged, including under `--dry-run`. This is a client-side check, not atomic `If-Match` locking.

#### Scenario: Concurrent edit detected
- **GIVEN** `automation` `evening_lights` was modified in the HA UI since its hash was read
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json --if-hash <old-hash>`
- **THEN** it fails with `conflict` and HA is unchanged

#### Scenario: Guarded delete of a missing config
- **GIVEN** no editor-managed config exists for `evening_lights`
- **WHEN** the user runs `hactl apply automation evening_lights --delete --if-hash <old-hash>`
- **THEN** it fails with `not_found` without modifying HA or creating a backup

### Requirement: YAML-defined IDs are not shadowed
HA accepts a write to an ID it has no editor-managed config for, even when a YAML-defined resource of that kind already uses the ID, and then stores a second definition with the same ID. When no editor-managed config exists for `<id>` but a live entity of that kind carries `<id>` as its config ID, `hactl apply` (including `--dry-run`) SHALL fail with `conflict` naming that entity, without modifying HA or writing a backup.

#### Scenario: YAML automation with the same ID
- **GIVEN** automation `hall_motion` is defined in YAML and has no editor-managed config
- **WHEN** the user runs `hactl apply automation hall_motion --file auto.json`
- **THEN** it fails with `conflict` naming `automation.hall_motion`, and HA is unchanged

### Requirement: Automatic backup and read-back verification
Before updating or deleting an existing resource, `hactl apply` SHALL atomically write a local backup `{ backupId, context, url, kind, id, createdAt, config }` at `backups/<backup-id>.json` in the state folder with file mode `0600` and dir mode `0700`. After writing to HA, it SHALL read back to verify persistence and print `{ operation, kind, id, hash, backupId, verified: true }` with the read-back `hash` (`backupId` omitted on `create`, `hash` on `delete`). Backups are never pruned.

#### Scenario: Verified update with backup
- **GIVEN** `automation` `evening_lights` exists
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json`
- **THEN** a backup file is written with mode `0600`, HA is updated, the saved config is read back, and stdout prints `{ "operation": "update", "kind": "automation", "id": "evening_lights", "hash": "...", "backupId": "...", "verified": true }`

### Requirement: Read-back allows for how HA stores configs
The read-back SHALL match when the saved config differs from the submitted one only in how HA stores it: an added `id` for automations and scenes, and an automation's `trigger`, `condition` and `action` renamed to `triggers`, `conditions` and `actions`. Any other difference SHALL fail with `ha_error`, naming the backup to roll back with if a backup was made.

#### Scenario: Singular automation keys
- **WHEN** the user applies an automation written with `trigger` and `action`, and HA saves it with `id`, `triggers` and `actions`
- **THEN** the read-back matches and the output has `verified: true`

### Requirement: Rollback from local backup
`hactl rollback <backup-id>` SHALL read a standalone apply backup and check its context name and normalized URL. A missing backup SHALL fail with `not_found`; a target mismatch SHALL fail with `usage_error` before connecting. Read-only `--dry-run` SHALL show the exact live canonical hash (`currentHash`) or confirmed absence (`currentAbsent: true`) with a redacted diff that preserves credential changes. A successful restore SHALL verify persistence by read-back.

#### Scenario: Rollback restores previous config
- **GIVEN** the backup matches the active context and URL, and the live config still has the hash the user reviewed
- **WHEN** the user runs rollback with that hash
- **THEN** rollback restores the saved config and prints the verified read-back hash

#### Scenario: Cross-context or URL-mismatch rollback rejected
- **WHEN** the active context name or normalized URL differs from the backup's
- **THEN** rollback fails with `usage_error` without making a network call

#### Scenario: Webhook ID change remains visible in the redacted preview
- **GIVEN** the backup and the live config differ only in a webhook ID
- **WHEN** the user previews the rollback
- **THEN** the diff shows the changed field with both values redacted

### Requirement: Restore requires a fresh live precondition
A mutating rollback SHALL require exactly one of `--if-hash <sha256>` or `--if-absent` and recheck the expectation immediately before writing. Neither option SHALL be accepted with `--dry-run`. Unavailable reads, including generic HTTP 404 responses, SHALL NOT count as absence. A stale expectation or a YAML-defined config key collision SHALL fail with `conflict` without writing.

#### Scenario: Newer edit after reviewing restore
- **WHEN** the supplied live expectation no longer matches the config
- **THEN** rollback fails with `conflict` and leaves the newer value intact

#### Scenario: Missing body versus unavailable
- **WHEN** `--if-absent` is given but the adapter cannot establish absence
- **THEN** rollback refuses without writing

#### Scenario: Restoring over a renamed YAML-defined script is refused
- **GIVEN** a live YAML-defined script has the backup's config key and a renamed entity ID
- **WHEN** the editor config is absent and the user attempts rollback with `--if-absent`
- **THEN** rollback fails with `conflict` without writing

### Requirement: Component rollback
`hactl rollback <backup-id>` SHALL accept component backups, bound to their context name, normalized URL, SSH target and install, failing with `usage_error` before connecting on a mismatch. `--dry-run` SHALL print the live manifest hash and the redacted backup paths that differ from live. A restore SHALL require `--if-hash` of the live manifest, lay the backup's files over the live tree without removing any, and verify by read-back.

#### Scenario: Restore replaced files
- **GIVEN** a push replaced `__init__.py` and wrote a backup
- **WHEN** the user runs rollback for it with the current live manifest hash
- **THEN** `__init__.py` has its previous bytes, files the push added remain, and the output reports `restartRequired: true`

#### Scenario: Restore removed files
- **GIVEN** a push with `--remove-missing` removed `legacy.py` and wrote a backup
- **WHEN** the user runs rollback for it with the current live manifest hash
- **THEN** `legacy.py` is back with its previous bytes

#### Scenario: Live tree changed after the preview
- **WHEN** the live manifest hash differs from `--if-hash` at restore time
- **THEN** rollback fails with `conflict` and changes no file

#### Scenario: Backup for another target
- **WHEN** the active context's SSH target or install differs from the backup's
- **THEN** rollback fails with `usage_error` without connecting
