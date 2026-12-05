# Tasks

## 1. Config store, hashing, reference validation and HTTP helpers

- [ ] 1.1 Add `conflict` to `ErrorCode` and `ConflictError` in `src/errors.ts`
- [ ] 1.2 Extend `getJson` in `src/ha.ts` (already generalized for `GET`/`POST`, optional JSON body, `timeoutMs`, and `onTimeout`) to also accept `method: 'DELETE'` for `/api/config/<kind>/config/<id>` requests
- [ ] 1.3 Create `src/config-store.ts` with canonical SHA-256 hashing, recursive reference walker (`entity_id`, `area_id`, `device_id`, `floor_id`, `label_id`, `action`/`service`, skipping Jinja templates), structural diffing, and atomic `0600` backup read/write in `$XDG_STATE_HOME/hactl/backups/`

## 2. Read commands (`get automations|scripts|scenes`)

- [ ] 2.1 Implement `src/commands/get/automations.ts`, `src/commands/get/scripts.ts`, and `src/commands/get/scenes.ts` with list summaries, single-item detail + `hash`, `--limit`/`--count`, and redaction; register in `src/commands/get/index.ts`
- [ ] 2.2 Add unit tests in `tests/config-workflows.test.ts` covering list, single get, `not_found`, and redaction

## 3. Mutating commands (`apply`, `rollback`)

- [ ] 3.1 Implement `src/commands/apply.ts` with `--file`, `--delete`, `--dry-run`, `--if-hash`, `--allow-unknown-refs`, pre-flight reference validation, automatic backup, and post-write read-back verification; register in `src/app.ts`
- [ ] 3.2 Implement `src/commands/rollback.ts` with context-binding check, `--dry-run`, and read-back verification; register in `src/app.ts`
- [ ] 3.3 Add unit tests for reference validation (unknown entity/service rejected, Jinja skipped), `--dry-run`, `--if-hash` conflict, backup creation (`0600`), read-back verification, and cross-context rollback rejection

## 4. Help and verification

- [ ] 4.1 Update root `--help` to add `apply` and `rollback` while preserving existing read/write entries, including discovery. Update `get --help` and document the config ID versus entity ID in each config resource's help; verify in `tests/help.test.ts`.
- [ ] 4.2 Run `npm run check` and verify all tests pass

## Workflow follow-up

- Archive the change after review.
