# Tasks

## 1. Planning and apply

- [x] 1.1 Plan an unbaselined existing entry as converged when its fingerprint equals HA's, else divergent with a blocked reason naming `sync adopt --overwrite`, and record the baseline for approved converged entries without one. Verify with tests for a fresh enrollment where all entries match, one differing entry, an unbaselined tombstone that stays refused, and a live change between plan and apply that fails with `conflict`.

## 2. Adopt overwrite

- [x] 2.1 Add `--overwrite` to `sync adopt` for existing entries without a baseline, keeping the entry's path and meta handling and using the same intent and recovery bookkeeping as pull. Verify with tests for an overwrite, a baselined entry refused with `conflict`, a component directory and an interrupted overwrite recovered on the next run.

## 3. Help

- [x] 3.1 State in `sync enroll --help`, the `sync` overview, `sync plan --help` and `sync adopt --help` where enrollment and baselines live, what a new checkout or lost state looks like and how to re-baseline. Verify the help text in the CLI help test.

## 4. Verification

- [x] 4.1 On the local test instance, enroll a workspace, adopt several kinds, remove the sync state, enroll again, then plan, apply and overwrite one differing entry. Run `npm run check` and `openspec validate recover-sync-baselines --strict`.

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
