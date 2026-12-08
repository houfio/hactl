# Tasks

## 1. Shared lifecycle and dashboards

- [ ] 1.1 Add the storage item adapter shape and write `apply` guards, previews, backups, deletes, partial-write reporting and `rollback` once against it. Refuse older dashboard backups with `usage_error`. Test the shape with a fake adapter: confirmed absence versus a failed list read, stale hashes, no-ops, a token in a backup, and a failed second call reporting the finishing command.
- [ ] 1.2 Implement the dashboard adapter: metadata from the dashboard list, the hash over `{ meta, body }`, create, metadata update, body clear, delete, the `get_panels` collision check and recovery-mode refusal for every write. Add `icon`, `sidebar` and `requireAdmin` to `get dashboards <url-path>`. Test hashes for a body, a missing body and an unset icon, panel and YAML-mode collisions, and admin refusals.
- [ ] 1.3 Extend `apply dashboard` with `--if-absent` creates, metadata flags, metadata-only updates and `--delete`, keeping `--if-hash` for every listed dashboard, and restore or recreate dashboards in `rollback`, including clearing a body. Test flag conflicts, a missing title, a path without a hyphen, a first body save via `--if-hash`, editor kinds refusing dashboard flags, exact restores and recreation after delete. Update the `get dashboards`, `apply` and `rollback` help.

## 2. Helpers

- [ ] 2.1 Implement the helper adapter for the nine domains: storage lists, YAML helpers recognized from their states, per-domain normalization and the hash over the stored form, and `get helpers [<domain>.<id>]`. Test each domain against stored items from the local test instance, including timer durations and `input_number` defaults, a YAML helper without hash, and document the command in its help.
- [ ] 2.2 Add the `helper` kind to `apply` and `rollback` with ID validation, creates that set the requested ID, replacements and deletes. Test YAML collisions, an unexpected HA-assigned ID, a failed rename after create, the entity named in delete previews, and recreation with the same ID and entity ID. Update the `apply` and `rollback` help, stating that registry settings are not restored.

## 3. Sync

- [ ] 3.1 Add the required `meta` block to dashboard entries with a manifest version bump, written by adopt and pull and covered by fingerprints. Plan and apply dashboard creates, approved tombstones and `--accept-deletion` pulls through the adapter. Test entries without `meta`, a title-only pull, panel collisions, a new tombstone without ownership, a body removed while the dashboard stays listed, and a failed body save after create finished by the next plan.
- [ ] 3.2 Register the `helper` kind with JSON body files through the same adapter. Test default-only helper differences, YAML-defined helpers, creates, tombstones and `--accept-deletion` pulls. Update the `sync` help.

## 4. Verification

- [ ] 4.1 Exercise every kind through get, apply, rollback and sync on the local test instance, including a YAML-mode dashboard and recovery mode. Run `npm run check` and `openspec validate add-storage-lifecycle --strict`.

## Workflow follow-up

- Update the `dashboard-commands` Purpose in the main spec to cover creating, updating and deleting whole storage dashboards.
- Commit the implementation, then archive the change and commit the archive separately.
