# Tasks

## 1. Reads

- [ ] 1.1 Add `aliases`, `icon` and `entityCategory` to single entities, `aliases` and `icon` to single areas, and `via` and `entryType` to device summaries. Test each field present and absent, and update the `get entities`, `get areas` and `get devices` help.
- [ ] 1.2 Add `get exposed-entities` and `get blueprints [<domain>/<path>]` with `--domain`. Test exposure to several assistants, an entity exposed to none being omitted, blueprint inputs, load errors, admin refusals and empty results, and document both commands in their help.

## 2. Snapshot and diff

- [ ] 2.1 Move snapshots to version 3 with the new entity, area and device fields and the `configEntries` section, including scoping. Test scoped and unscoped config entries, each new field, counts in `--out`, and update the `snapshot` help to list each section's fields.
- [ ] 2.2 Diff `configEntries` and refuse version 2 snapshots. Test a deleted integration, a changed alias and area icon after `registry` writes, and the version error, and update the `diff` help.

## 3. Verification

- [ ] 3.1 Capture a snapshot on the local test instance, change aliases, icons, labels, hidden state and an integration with hactl, and diff. Read exposed entities and blueprints. Run `npm run check` and `openspec validate extend-instance-reads --strict`.

## Workflow follow-up

- Update the `resources` Purpose in the main spec to name exposed entities and blueprints.
- Commit the implementation, then archive the change and commit the archive separately.
