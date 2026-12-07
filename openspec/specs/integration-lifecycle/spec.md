# integration-lifecycle Specification

## Purpose

Lets a person or agent reload a config entry or remove it after reviewing its registry impact, without SSH and without implying that removal can be undone.

## Requirements

### Requirement: Reload an exact config entry
`hactl integration reload <entry-id>` SHALL read that exact entry and ask HA to reload it, without SSH. It SHALL fail with `not_found` for a missing entry and with `conflict` for an entry HA reports as not supporting unload or as disabled, sending no reload. After HA answers, it SHALL reread the entry and print `{ id, requireRestart, state }` when it is `loaded`, or otherwise fail with `ha_error` naming the observed state and reason.

#### Scenario: Entry without unload support
- **GIVEN** an entry reports `supports_unload: false`
- **WHEN** the user runs `hactl integration reload` for it
- **THEN** it fails with `conflict` and sends no reload request

#### Scenario: Reload that does not load
- **WHEN** HA accepts a reload but the reread entry is not `loaded`
- **THEN** the command fails with `ha_error` naming the observed state and reason, and prints nothing on standard output

### Requirement: Unknown reload outcome
When the reload request fails after it may have been sent, the command SHALL reread the entry, fail with `ha_error` stating that the outcome is unknown and the observed state, and SHALL NOT resend the request.

#### Scenario: Connection lost after sending
- **WHEN** the connection fails while HA processes a reload
- **THEN** the command reports the outcome as unknown without retrying

### Requirement: Preview config-entry removal
`hactl integration delete <entry-id> --dry-run` SHALL print, without changing HA, the redacted entry metadata, its subentry count, the entities it owns, the devices that would be removed because it is their only entry, and the devices that would only be unlinked. When the impact is complete it SHALL include an approval `hash`; if a registry read fails, it SHALL name the unavailable data and give no hash.

#### Scenario: Shared device
- **GIVEN** a device belongs to the entry and to another entry
- **WHEN** the user previews deleting the entry
- **THEN** the device is listed as unlinked, not removed

#### Scenario: Entities placed on another entry's device
- **GIVEN** the entry owns an entity attached to a device of another entry
- **WHEN** the user previews deleting the entry
- **THEN** the entity is listed as removed and the device is not listed

### Requirement: Guarded config-entry removal
Without `--dry-run`, delete SHALL require `--approve <hash>`. The hash SHALL cover the active target, entry ID, modification time, state, disabled state and impact. The command SHALL recompute it immediately before deleting and fail with `conflict` on a mismatch. It SHALL verify removal by a `not_found` entry read, print `{ id, requireRestart, verified: true }`, and keep no backup.

#### Scenario: Impact changes after the preview
- **WHEN** a new device joins the entry after the preview
- **THEN** the old hash fails with `conflict` and nothing is deleted

#### Scenario: Removal cannot be verified
- **WHEN** HA accepts the delete but the entry read fails other than with `not_found`
- **THEN** the command fails with `ha_error` and does not report verified removal

### Requirement: Integration lifecycle effects and help
`integration reload` and `integration delete` without `--dry-run` can change HA; the preview SHALL NOT. Help SHALL cover exact entry IDs, the refused entries, the meaning of `requireRestart`, the preview's registry scope, approval, that removal cannot be undone with `rollback`, and that references in automations, scripts and dashboards are not updated.

#### Scenario: Group help
- **WHEN** the user runs `hactl integration --help`
- **THEN** it distinguishes reload and delete from read-only `hactl get integrations`
