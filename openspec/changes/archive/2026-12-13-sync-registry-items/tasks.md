# Tasks

## 1. Lock entries

- [x] 1.1 Parse and write the lock as `{ version: 1, items }` with `{ hash }` entries for every kind, failing with `config_error` on any other shape or version and on unknown entry fields; verify "Lock without a version" and "Lock from a newer hactl", and update the existing lock tests

## 2. Registry sync kinds

- [x] 2.1 Declare `sync` for floor, label, area, device and entity (folders `floors`, `labels`, `areas`, `devices`, `entities`) and renumber every kind's `sync.order` to floor, label, area, helper, script, scene, automation, device, entity, dashboard, component; verify "Registry items around the configs" and that the existing push-order tests still pass
- [x] 2.2 Validate entity file and lock IDs with the entity ID pattern and derive the `<kind>` usage message from the sync kinds; verify "Invalid entity file name"
- [x] 2.3 Fill omitted registry fields with their cleared values before planning a sync write, and refuse `entityId` in entity files; verify the "Registry files describe the whole record" scenarios
- [x] 2.4 Pull the new kinds through the shared registry write spec, with a `not_found` hint for entities without a registry entry; verify "Start managing an entity's metadata" and extend the pull-then-push no-op test to every new kind

## 3. Entity lookup by registry ID

- [x] 3.1 Resolve a locked entity by its lock entry's registry ID first and its entity ID second, reading the registry list only when needed, and record the current registry ID after every pull and verified push operation; verify the "Locked entities are found by their registry ID" scenarios
- [x] 3.2 Follow a rename made in HA in pull: move the file and lock entry, list it in `renamed` with `from`, and skip or fail on local edits or an occupied target; verify the "Pull follows entity renames made in HA" scenarios
- [x] 3.3 Refuse a push, even with `--force`, when a locked entity was renamed in HA; verify "Push after a UI rename"

## 4. Push rules

- [x] 4.1 Declare `sync.provides` for area, floor and label, add what the push's creates provide to the known reference sets and remove what its deletes provide; verify the "Push references to items it creates or deletes" scenarios
- [x] 4.2 Stop with `ha_error` when an area, floor or label is created under another ID, leaving the workspace and lock unchanged; verify the "Push stops at IDs Home Assistant assigns" scenarios
- [x] 4.3 Plan an unlocked entity file whose entity is absent as pending when the push creates a helper, script, scene or automation, plan it again right before its write, and show it in `--dry-run` as an `update` with `pending: true`; report a locked entity or device HA no longer has as a conflict; verify the "Entities and devices are never created" scenarios
- [x] 4.4 Fail a locked entity or device without a file with `config_error` before any write, dropping only the lock entry when HA no longer has it; verify the "Entities and devices are never deleted" scenarios

## 5. Help and docs

- [x] 5.1 Update the `hactl sync`, `sync pull` and `sync push` help for the lock format, new folders, whole-record files, write order, rename following, assigned IDs, pending entities and the entity and device rules, and the README's sync section; verify the help test and `npm run check`

## 6. Instance check

- [x] 6.1 Load `automation`, `script` and `scene` in `scripts/dev-ha.yaml`, and on the local test instance push a workspace with a floor, label, area, helper, automation, their entity files and a pulled device, plus an area whose name gives another ID; verify the order, the stop after the assigned ID, and that pushing again after renaming the file finishes and a third push is all no-ops
- [x] 6.2 On the local test instance, rename a locked entity in HA and verify push refuses it and pull moves its file and lists it in `renamed`
- [x] 6.3 On the local test instance, check whether an entity's aliases hold the name placeholder after it is exposed to a voice assistant, and whether pushing a synced aliases edit removes it; record the outcome in the design's risks

## Workflow follow-up

- Commit the implementation as a breaking change, then archive the change and commit the archive separately.
