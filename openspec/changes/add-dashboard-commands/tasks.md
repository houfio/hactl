# Tasks

## 1. Dashboard reads

- [ ] 1.1 Add `get dashboards` with list-first lookup, mode, confirmed missing body and recovery-mode refusal. Test storage, YAML-mode, unlisted, no-body, string-body and refused reads, and that the default dashboard is never targeted.
- [ ] 1.2 Add the `yaml` dependency and bounded body and patch decoding with canonical hashing and semantic diff. Test duplicate keys, custom tags, alias bombs, non-JSON values, invalid patch paths, card moves and comment-only changes.

## 2. Guarded writes and recovery

- [ ] 2.1 Add `apply dashboard` with preview, reference checks, `--if-hash` or `--if-absent`, recheck before saving and read-back. Test stale hashes, YAML-mode refusal, recovery mode at dispatch, no-ops, first saves, redaction placeholders and a mismatched read-back.
- [ ] 2.2 Add dashboard backups and `rollback` support. Test private file modes, cross-target refusal, an intervening edit, and that a first save offers no rollback.
- [ ] 2.3 Generalize the redaction and state-folder wording in code comments and help where it names only apply backups. Document routes, inputs, guards, backups and rendering limits in CLI help.
- [ ] 2.4 Exercise reads and saves on a disposable instance with storage and YAML-mode dashboards. Run `npm run check` and `openspec validate add-dashboard-commands --strict`.
