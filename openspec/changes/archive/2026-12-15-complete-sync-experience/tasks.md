# Tasks

## 1. Establish comparison semantics

- [x] 1.1 Record source/test size and existing sync behaviour. Pin version 1 lock bytes, entity identity fallback, protected records, successful outputs and partial push recovery with existing fixtures.
- [x] 1.2 Extract local canonicalization through typed kind hooks where needed. Check parity with actual pulled and verified files across all syncable kinds, including cleared registry fields, omitted defaults, comments, redaction and component manifests. Require no connection for local comparison.
- [x] 1.3 Share file/lock enumeration, presence and hash comparisons with existing planners. Test the status matrix independently, including both deletion directions, divergent edits, matching unlocked files and rename precedence.

## 2. Expose status

- [x] 2.1 Implement `sync status [<kind> [<id>]] [--all]` with deterministic JSON and pre-connection input checks. Filter before fetching, use registry identity and require SSH only for selected components.
- [x] 2.2 Verify empty, first-push and populated workspaces, clean filtering, aliases after rename, occupied destinations, absent targets and failed reads. Assert no file, lock, HA or Git effects, no partial results and no push validation calls.

## 3. Guard workspace writers

- [x] 3.1 Serialize mutating sync commands from before planning through cleanup. Refuse competing or abandoned guards, preserve owner checks and ensure previews/status detect observed contention without writing.
- [x] 3.2 Recheck expected lock and affected paths before mutation, including missing paths, byte-only edits and rename destinations. Test two processes in one workspace, independent workspaces, external changes, stale guards and handled failures.

## 4. Forget safely

- [x] 4.1 Implement single-target offline forget with `--dry-run` and narrowly scoped `--force`. Verify presence, lock and canonical content, release ownership before removing a path, and detach component directories before cleanup.
- [x] 4.2 Test without configuration, token, keychain, Git or SSH. Cover absent and untracked paths, modified files, invalid YAML, symlinks, ignored component content and failure on either side of lock persistence. Prove a completed forget prevents the next push from touching the item.

## 5. Preview and checkpoint pull

- [x] 5.1 Separate pull decisions from execution, including pure header comparison, projected rename occupancy and component manifest decisions. Retain verified transfers, redaction, byte preservation and targeted versus bare conflict semantics.
- [x] 5.2 Implement `sync pull --dry-run` for both scopes. Compare actions to actual effects on identical fixtures, including empty directories, first pull, header-only, lock-only, deletion, forced edits, occupied moves and no-op trees.
- [x] 5.3 Stage replacements, check destinations exclusively and checkpoint each completed lock change. Inject failure during a rename, component swap, checkpoint and subsequent pull item; verify prior progress and actionable recovery.

## 6. Protect push

- [x] 6.1 Replace implicit overwrite with conditional adoption. Update the existing takeover test, preview markers and batch preflight. Verify matching adoption, divergent takeover with and without force, mixed batches, pending entities and HA-assigned IDs.
- [x] 6.2 Recheck planned identity, existence and content with fresh reads before HA changes and lock-only decisions. Test late edits even under force, unexpected creation, deletion, renamed targets and normal dependency-created entities.
- [x] 6.3 Distinguish rejection from uncertain write or checkpoint outcomes. Inject a lost reply after successful creation and verify status, safe retry, failure counts and no duplicate HA write. Preserve existing verification and protected-kind restrictions.

## 7. Explain and verify

- [x] 7.1 Update root, sync and contextual help, conflict hints, README and release guidance. Explain the breaking takeover change, batch force, stale guard recovery, ownership, offline forget risks and preview limits. Run offline width, example parsing and effect checks.
- [x] 7.2 Run `npm run check`, strict OpenSpec validation and source/bundle comparisons for JSON, errors and exit codes. Inspect actual request counts and before/after source and test growth; remove redundant abstractions and checks.
- [x] 7.3 Verify read-only discovery and scoped status against a real instance. Use disposable fixtures for pull, dry runs, adoption, push, repeat no-op and forget; compare workspace bytes, lock version and live state before and after. Report blocked checks explicitly.

## Workflow follow-up

- Commit implementation separately from this proposal. Sync approved spec deltas and archive the completed change in a separate commit.
