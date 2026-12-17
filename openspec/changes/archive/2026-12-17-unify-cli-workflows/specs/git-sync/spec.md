## MODIFIED Requirements

### Requirement: Status scope
Without `--unmanaged`, `hactl sync status [<kind> [<id>]] [--all]` SHALL compare the union of workspace paths and locked IDs against live HA, filtered before remote reads. It SHALL NOT write, invoke Git or discover unrelated HA items. Print a JSON array ordered by lock kind order then ID (ordinal), omitting `clean` unless `--all`. Completed comparisons exit 0 even for conflicts. Invalid inputs or failed reads SHALL fail without partial stdout.

#### Scenario: First push
- **GIVEN** a valid workspace file but no lock
- **WHEN** running `sync status`
- **THEN** it compares the file without starting a workspace; with neither files nor lock it fails `config_error` before connecting

#### Scenario: Narrow selection
- **WHEN** requesting status for a clean script in a workspace that also contains components
- **THEN** the result is `[]` without using SSH; `--all` includes just that script
- **AND** a valid ID absent from both file and lock fails `not_found` without querying HA, while an empty kind selection in a workspace returns `[]`

#### Scenario: Failed remote read
- **WHEN** HA rejects the request for the last selected item
- **THEN** the command propagates the error, not a deletion or a partial list

### Requirement: Status classification
Each ordinary status row SHALL contain `{ kind, id, status }`. Compare file forms to v1: exact package bytes, component manifests, otherwise canonical JSON. Report observed state, not permission to perform an operation. Unlocked files SHALL report `local_added` if absent remotely, `untracked_match` if identical, or `takeover` if different. Locked items follow the cases below, with tracked renames taking precedence.

#### Scenario: One side changed
- **WHEN** only one side differs from the base
- **THEN** report `local_modified`, `local_deleted`, `remote_modified` or `remote_deleted` according to side and presence, even for protected records

#### Scenario: Both sides compared
- **WHEN** both sides match the base or both differ from it
- **THEN** report `clean` for two base matches, `converged` for the same edit, `converged_deleted` for two absences and `conflict` for divergent edits or edit versus deletion

#### Scenario: Registry rename
- **WHEN** the stable registry ID resolves to a different entity ID
- **THEN** the old ID reports `remote_renamed` with `newId`, `local` (`unchanged`, `modified` or `missing`) and `occupied` (destination file or lock exists), even if the old ID was reused

#### Scenario: Not a validation pass
- **WHEN** a new file targets an absent device
- **THEN** status reports `local_added` but push still cannot create the device

### Requirement: Sync decisions and recovery
Offline sync help SHALL distinguish observed drift from planned actions, show previews before mutations and explain ownership, force limits and interrupted-operation recovery. Conflict hints SHALL identify the item and safe next step, distinguishing remote changes, divergent edits, takeover and stale plans. Help SHALL NOT imply that previews reserve resources or that forced pushes affect only one file.

#### Scenario: Review a takeover
- **WHEN** a push would overwrite a different unlocked item
- **THEN** the diagnostic identifies an untracked live ID, points to status and `sync push --dry-run`, and warns that force covers the entire batch

#### Scenario: Forget safely
- **WHEN** running `hactl sync forget --help` without configuration
- **THEN** it shows the preview first, explains offline removal of the path and entry, warns that formatting, comments and ignored component files can be lost, and recommends moving wanted files outside managed folders first

#### Scenario: Compare before pulling
- **WHEN** reading sync help
- **THEN** it explains that ordinary status compares files and lock entries while `--unmanaged` explicitly discovers additional HA items, and directs users to `sync pull --dry-run` for local effects including skipped edits

## ADDED Requirements

### Requirement: Unmanaged inventory
`sync status [kind] --unmanaged` SHALL list live pull candidates absent from both workspace paths and lock entries, as `{kind,id,status:"unmanaged"}` in status order. Exclude renamed locked entities by registry identity. Use the existing safe workspace directory even if empty. Do not write or invoke Git. Reject an ID or `--all` with `usage_error` offline. Failed reads produce no partial list.

#### Scenario: Inventory before adoption
- **WHEN** running `sync status automation --unmanaged` in an empty directory
- **THEN** list discoverable stored automations, not YAML-only items, without creating a lock or changing what bare pull manages

#### Scenario: Do not rediscover renames or takeovers
- **WHEN** one live item has an unlocked file and another is a renamed locked entity
- **THEN** neither appears as unmanaged; ordinary status retains its existing classifications

### Requirement: Inventory coverage
Unfiltered unmanaged status SHALL enumerate API-backed sync kinds only. Explicit kind selection SHALL restrict reads to that kind and use its normal prerequisites, including SSH for package or component. Only list items with a readable pull representation; absent singleton preferences are not candidates. Help SHALL explain coverage and targeted pull previews.

#### Scenario: No implicit SSH
- **WHEN** no SSH target is configured
- **THEN** unfiltered discovery avoids SSH and `sync status package --unmanaged` fails `ssh_not_configured`
