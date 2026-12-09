# dashboard-commands Specification

## Purpose

Lets a person or agent read, create, update and delete named Home Assistant storage dashboards, including their metadata and body, and restore them from a private backup, without a Git workspace.

## Requirements

### Requirement: Read named dashboards
`hactl get dashboards` SHALL list HA's named dashboards as `{ id, title, mode }` sorted by `id` (the URL path), without SSH. `hactl get dashboards <url-path>` SHALL resolve that exact path in HA's dashboard list, failing with `not_found` if it is absent, and print `{ id, title, icon, sidebar, requireAdmin, mode, hash, config }` with the redacted body, or `bodyAbsent: true` for a storage dashboard HA confirms has no saved body. `icon` SHALL be omitted when unset.

#### Scenario: Named dashboard without a body
- **WHEN** HA lists a storage dashboard and reports no saved body for it
- **THEN** the command prints `bodyAbsent: true` and a hash instead of failing with `not_found`

#### Scenario: Default dashboard
- **WHEN** the user names a path that is not in HA's dashboard list
- **THEN** it fails with `not_found` and never reads the default dashboard instead

#### Scenario: Metadata shown
- **WHEN** the user runs `hactl get dashboards home-wall`
- **THEN** the output holds the dashboard's title, sidebar and admin settings next to its body

### Requirement: Dashboard evidence
Only HA's "No config found." answer for a listed storage dashboard SHALL establish a missing body, and only a successful list read without the URL path SHALL establish a missing dashboard; other read failures SHALL be reported as errors, not absence. In HA's recovery mode, body reads and every dashboard write SHALL fail with `ha_error`, since HA hides stored bodies there.

#### Scenario: Recovery mode
- **GIVEN** HA runs in recovery mode
- **WHEN** the user reads a storage dashboard
- **THEN** it fails with `ha_error` rather than reporting a missing body

#### Scenario: Recovery mode blocks a delete
- **GIVEN** HA runs in recovery mode
- **WHEN** the user deletes a storage dashboard
- **THEN** it fails with `ha_error` and HA keeps the dashboard

### Requirement: Dashboard input
`hactl apply dashboard <url-path>` SHALL take at most one of `--file <path|->` (one YAML 1.2 mapping of JSON-compatible values) or `--patch <path|->` (one JSON Patch array applied to the existing object body), plus metadata flags; `--delete` excludes all of them. Input size, nesting, patch length and alias expansion SHALL be bounded. Duplicate keys, custom tags, non-JSON values, failed patches, non-mapping results and placeholders SHALL be refused before saving.

#### Scenario: Include tag
- **WHEN** a dashboard file contains an HA YAML include tag
- **THEN** apply fails with `usage_error` without saving

#### Scenario: Nothing to change
- **WHEN** the user runs `hactl apply dashboard home-wall --if-hash <hash>` without a body or metadata flag
- **THEN** it fails with `usage_error` and opens no connection

#### Scenario: Delete with a body
- **WHEN** the user combines `--delete` with `--file`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Compare and check the complete body
The dashboard hash SHALL be the SHA-256 of the canonical JSON of `{ meta: { title, icon, sidebar, requireAdmin }, body }`, with an unset icon and a missing body as `null`, excluding HA's internal dashboard ID and mode. The diff SHALL ignore mapping key order, keep sequence order and keep unknown card keys. The complete desired body SHALL pass the shared check for literal configuration references, which for dashboards also covers the entity IDs in card `entity` and `entities` values.

#### Scenario: Patch moves a card
- **WHEN** a valid patch moves a card within a cards array
- **THEN** the move is shown as a change and the complete resulting body is saved

#### Scenario: Title changed elsewhere
- **WHEN** someone renames the dashboard in HA's UI after the user read its hash
- **THEN** a body save with the old `--if-hash` fails with `conflict`

#### Scenario: Unknown entity in a card
- **WHEN** a card in the desired body has `entity: sensor.nope` or `entities: [sensor.nope]` and no such entity exists
- **THEN** the dry run lists it under `issues`, and a save fails with `not_found` unless `--allow-unknown-refs` is given

### Requirement: Dashboard preview and guarded save
`--dry-run` SHALL print the redacted operation, live hash or `absent: true`, desired hash, diff of metadata and body, and reference issues without writing or backing up. A write SHALL require exactly one of `--if-hash <sha256>` for a listed dashboard or `--if-absent` for an unlisted one. Immediately before writing, apply SHALL recheck the mode, recovery mode and live state, failing with `conflict` on a mismatch. YAML-mode dashboards SHALL be refused with `conflict`.

#### Scenario: Another editor changed the dashboard
- **WHEN** the live hash no longer matches `--if-hash`
- **THEN** apply fails with `conflict` and saves nothing

#### Scenario: First body on a listed dashboard
- **GIVEN** a listed storage dashboard has no saved body
- **WHEN** the user runs `hactl apply dashboard home-wall --file wall.yaml --if-absent`
- **THEN** it fails with `conflict` and the hint names the dashboard's current hash for `--if-hash`

### Requirement: Dashboard backup and read-back
Before any write to an existing dashboard, apply SHALL write a private standalone backup holding its metadata, raw body or `null`, URL path, context and normalized URL. A create and a matching no-op SHALL write no backup. After writing, apply SHALL read the dashboard back and report verified persistence only when its hash matches, without claiming the frontend renders it.

#### Scenario: Read-back differs
- **WHEN** HA acknowledges the save but the read-back body differs
- **THEN** apply fails with `ha_error` naming the backup

#### Scenario: Backup of a dashboard without a body
- **WHEN** the user changes the title of a listed dashboard that has no body
- **THEN** a backup holding its metadata and a `null` body is written before the update

### Requirement: Guarded dashboard rollback
`hactl rollback <backup-id>` SHALL accept dashboard backups, bound to their context name, normalized URL and URL path, with a read-only `--dry-run` showing the redacted diff and live hash or absence. With `--if-hash` it SHALL restore the backup's metadata and body exactly, clearing a body when the backup has none. With `--if-absent` it SHALL recreate a deleted dashboard with that metadata and body. Every restore SHALL be verified by read-back.

#### Scenario: Change after the rollback preview
- **WHEN** the live hash differs from `--if-hash` at restore time
- **THEN** rollback fails with `conflict` and restores nothing

#### Scenario: Recreate a deleted dashboard
- **GIVEN** a dashboard was deleted with `apply --delete`, which printed a backup ID
- **WHEN** the user runs `hactl rollback <backup-id> --if-absent`
- **THEN** the dashboard is listed again with its previous metadata and body, and the output reports the verified hash

### Requirement: Create dashboards
`hactl apply dashboard <url-path> --if-absent --title <text>` SHALL create a storage dashboard with the given metadata (sidebar shown and admin not required unless flags say otherwise) and save the `--file` body when given. A URL path without a hyphen SHALL fail with `usage_error` before connecting. A path HA already serves as a panel SHALL fail with `conflict` at preview and before writing.

#### Scenario: Create with a body
- **WHEN** the user runs `hactl apply dashboard home-wall --if-absent --title Wall --file wall.yaml`
- **THEN** HA lists `home-wall` with title `Wall`, its body matches the file, and the output reports `operation: "create"` and the verified hash

#### Scenario: Path taken by a panel
- **GIVEN** HA serves a YAML-mode dashboard or built-in panel at `energy-view`
- **WHEN** the user creates `energy-view` with `--if-absent`
- **THEN** it fails with `conflict` and creates nothing

#### Scenario: Missing title
- **WHEN** the user runs `--if-absent` without `--title`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Partial dashboard writes
A create or rollback needs two HA calls. When the second call fails or cannot be verified after the first succeeded, the command SHALL fail with `ha_error` naming what was verified, the dashboard's live hash and the `apply dashboard --if-hash` command that finishes the write. It SHALL NOT undo the first call.

#### Scenario: Body save fails after create
- **WHEN** HA creates the dashboard but refuses the body
- **THEN** the command fails with `ha_error`, the dashboard stays listed without a body, and the hint holds its hash

### Requirement: Update dashboard metadata
`--title`, `--icon <mdi:name>`, `--clear-icon`, `--sidebar`/`--no-sidebar` and `--require-admin`/`--no-require-admin` SHALL change only the named metadata fields of a listed storage dashboard, alone or together with a body change. Conflicting flags SHALL fail with `usage_error` before connecting. The URL path cannot be changed.

#### Scenario: Hide from the sidebar
- **WHEN** the user runs `hactl apply dashboard home-wall --no-sidebar --if-hash <hash>`
- **THEN** only `sidebar` changes, the body is untouched, and the output reports the verified hash

#### Scenario: Conflicting flags
- **WHEN** the user passes `--icon mdi:wall --clear-icon`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Delete dashboards
`hactl apply dashboard <url-path> --delete --if-hash <sha256>` SHALL back up the dashboard, delete it with its body, verify that the list no longer holds it and print `{ operation: "delete", id, backupId, verified: true }`. Deleting an unlisted dashboard SHALL fail with `not_found`. Links to it in other dashboards SHALL stay.

#### Scenario: Delete and verify
- **WHEN** the user deletes `home-wall` with its current hash
- **THEN** HA no longer lists it, and the printed backup ID can recreate it with `rollback --if-absent`

#### Scenario: YAML-mode dashboard
- **WHEN** the user deletes a YAML-mode dashboard
- **THEN** it fails with `conflict` and HA keeps it
