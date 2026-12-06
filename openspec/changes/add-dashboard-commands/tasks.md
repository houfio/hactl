# Tasks

## 1. Standalone dashboard adapter

- [ ] 1.1 Add exact-path dashboard lookup and standalone reads; exercise storage, named-empty, default, YAML, missing and refused cases on supported disposable HA versions.
- [ ] 1.2 Implement bounded body/patch decoding and canonical comparison. Test ambiguous YAML, ordered arrays, custom keys, invalid patch paths and comment-only changes.

## 2. Guarded writes and recovery

- [ ] 2.1 Wire apply and preview through shared reference checks, live guards and verifiable read-back; test stale hashes, indeterminate absence, no-ops, first saves and unknown outcomes.
- [ ] 2.2 Extend standalone backups and rollback; test private file mode, cross-target refusal, intervening edits and refusal of sync preimages.
- [ ] 2.3 Document routes, flags, effects and rendering limits in CLI help. Run `npm run check` and `openspec validate add-dashboard-commands --strict`.
