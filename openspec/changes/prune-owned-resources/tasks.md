# Tasks

## 1. Remove tombstones

- [ ] 1.1 Drop the `delete: true` entry shape from the manifest parser, `desiredOf`, the `'delete'` export payload and the `adopt --overwrite` deletion-entry refusal, and update the strict-entry error message. Verify with a test that a `delete: true` entry fails with `config_error` before contacting HA, and replace the existing tombstone tests.

## 2. Prune in plan and apply

- [ ] 2.1 Add one helper that builds the expected item list (manifest entries, then baselined IDs without an entry sorted by kind and ID, with absent desired state) and use it in `planSync`, `preflight` and the apply loop instead of index pairing. Verify with tests for a plan mixing entries and prunes, and a baseline change between plan and apply refused with `conflict`.
- [ ] 2.2 Plan pruned items as delete when live matches the baseline, converged when confirmed absent, divergent and blocked (naming restore plus `sync pull`, or `sync release`) when changed in HA, unavailable when unreadable, and blocked naming `sync release` for components. Mark them `pruned: true` in the full review and summary rows. Verify with tests for each outcome and the summary row.
- [ ] 2.3 Replace recording the absent fingerprint with forgetting the baseline after a verified prune, an approved converged prune and recovery of an interrupted prune. Verify with tests that the next plan omits the ID, that re-adding an entry plans a create, and that an unverified prune stays owned.

## 3. Entry removal: pull and release

- [ ] 3.1 Extend the export intent with a forget form and a removed file or directory path, make `pull --accept-deletion` remove the entry, body file and baseline, and keep `layout`. Verify with tests for an accepted deletion, an interrupted one recovered on the next run, and the preserved layout.
- [ ] 3.2 Add `hactl sync release <kind> <id>` without opening an HA session: remove the entry and file or component directory and forget the baseline; refuse with `conflict` when the local body differs from the baseline; release a baselined ID without an entry; fail with `not_found` when neither exists. Verify with tests for each case, a component directory, an interrupted release and that no HA request is made.

## 4. Help

- [ ] 4.1 Update the `sync` overview, `sync plan --help`, `sync pull --help` and add `sync release --help`: the workspace declares the owned set, removed entries prune, components are not pruned, release stops managing without changing HA, and lost state forgets pending prunes. Verify the help text in the CLI help test.

## 5. Verification

- [ ] 5.1 On the local test instance, adopt an automation, helper and dashboard, remove two entries and plan, apply the prunes, edit a third in HA and confirm its prune is blocked, then release it. Run `npm run check` and `openspec validate prune-owned-resources --strict`.

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
