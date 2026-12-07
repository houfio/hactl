# Tasks

## 1. Workspace and enrollment

- [x] 1.1 Parse the strict versioned workspace, JSON bodies and safe in-workspace paths; test duplicate IDs/paths, malformed inputs, symlink escape and missing files.
- [x] 1.2 Add explicit enrollment and replacement, private versioned state and target coordination. Test changed project selectors, changed URLs, `--replace`, and independent checkouts.

## 2. Editor adapter and three-way planning

- [x] 2.1 Reuse editor config comparison and reference checks; implement typed present/absent/unavailable reads, exact and semantic fingerprints, and YAML collision checks. Cover endpoint-level 404, invalid/permission-refused reads, and stored-form equality.
- [x] 2.2 Implement adopt, pull and planning with redacted review, versioned private plans and explicit ownership. Test new/existing IDs without baselines, all drift outcomes, converged results, explicit pull of deletions, preserved local edits, secret-bearing exports and tombstones without prior ownership.

## 3. Apply and recovery

- [x] 3.1 Require plan-bound approval and verify target, input and whole-plan preflight. Recheck each operation before dispatch; test stale inputs/live state, failed validation, create races, and verified read-back.
- [x] 3.2 Persist local intents, private preimages and apply outcomes with crash-ordering tests. Add journal inspection and stderr IDs; test preflight refusal vs partial completion, interruption before and after dispatch, ambiguous read-back, and verified-only baseline advancement.
- [x] 3.3 Document sync effects, flags and output via CLI help and classify the sync routes in root help; cover local-only journal inspection, the missing instance ID, transport limits and read-back versus runtime activation.

## 4. Verification

- [x] 4.1 Exercise a disposable instance whose configuration includes the editor files, and one that does not: JSON versus plain-text 404, adopt/edit/apply/pull, YAML collision, API-visible backing-file drift, stale plans and reconnect/read-back.
- [x] 4.2 Run `npm run check` and `openspec validate add-git-sync-workflow --strict`.
