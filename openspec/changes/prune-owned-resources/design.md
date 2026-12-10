# Design

## Context

See proposal.md for the motivation. Relevant current behavior in `src/sync.ts`:

- The private enrollment holds `baseline: Record<key, Fingerprint>`. A key exists once adopt, pull or a verified apply accepted that ID; a verified tombstone delete currently sets the baseline to the absent fingerprint instead of removing it.
- `planSync` iterates only `workspace.entries`. The plan binds `input` (workspace digest) and `baseline` (`lineage` = hash of enrollment revision and the whole baseline map), so any change to the baseline set already invalidates a saved plan.
- `preflight` and the apply loop pair `plan.items[i]` with `workspace.entries[i]` by index and recompute desired state from the entry.
- `exportConfig` (adopt/pull) writes a private `Intent` (resource, expected workspace digest, baseline value, optional `absentFile`) before touching files; `recoverLocal` finishes the bookkeeping when the workspace digest matches the intent.
- The manifest parser accepts `{kind, id, delete: true}`; `desiredOf` maps it to `{ type: 'absent' }`.

## Goals / Non-Goals

**Goals:**
- Derive deletes from the owned set with the existing plan, approval, preimage and read-back guards.
- One local code path for removing an entry, shared by `pull --accept-deletion` and `release`.

**Non-Goals:**
- Deleting custom components or component files (separate change).
- Discovering desired state from the layout instead of the manifest.
- Migrating existing tombstones or absent-fingerprint baselines.

## Decisions

### The owned set is the baseline key set
Pruned candidates are `Object.keys(enrollment.baseline)` minus the manifest keys. No new state is introduced, and losing private state can only shrink the owned set, so it never causes a delete. Alternative considered: declaring managed kinds in the manifest and deleting every unlisted live resource of those kinds. Rejected: it deletes UI-created configs the workspace never saw and needs every resource adopted first.

### Pruned items are plan items without an entry
`planSync` appends pruned items after the manifest entries, sorted by kind then ID, with desired state `{ type: 'absent' }` and `pruned: true` on the plan item and review row. Outcome follows the existing `drift(baseline, absentFingerprint, live)` result: `local-only` with operation `delete` when live equals the baseline, `converged` when live is confirmed absent, otherwise `divergent`. Unavailable stays unavailable. Components short-circuit to `divergent` and blocked with the release hint.

### Preflight pairs by identity
Replace the index pairing with a lookup: the expected item list is the manifest entries followed by the recomputed pruned set (from the enrollment the plan's `lineage` already binds). Preflight requires the same keys in the same order and recomputes desired state per key, absent for pruned keys. The apply loop uses the same helper instead of `workspace.entries[entryIndex]`. The existing ownership check for deletes becomes "has a baseline and is not in the manifest".

### Forget instead of recording absence
Wherever a verified operation or approved converged item currently calls `setBaseline(..., op.desired)` and the desired state is absent, remove the key instead (a `forgetBaseline` helper beside `setBaseline`). This covers `executeWrite`, convergence bookkeeping and `recoverApply`. When recovery cannot verify a prune and sets the baseline to the live fingerprint, the ID stays owned and the next plan proposes the prune again if live still matches it.

### Entry removal shares the export intent
`pull --accept-deletion` and `release` both produce the manifest without the entry, delete the body file or component directory, and drop the baseline. The intent gains a `forget: true` form (no `value`) and `absentPath` replacing `absentFile` so a directory is covered; `recoverLocal` removes the key instead of setting it. `release` does not open an HA session: it only needs the enrollment, the workspace and the baseline check. A baselined ID without an entry skips the file steps and only forgets the baseline under the workspace lock.

### Removing tombstones
The manifest parser drops the `delete` shape, so `delete: true` fails as an unknown field with the existing strict-entry message updated to no longer mention it. `desiredOf`, the `'delete'` export payload and the `adopt --overwrite` deletion-entry refusal go away.

## Risks / Trade-offs

- [An entry removed by accident (bad merge) becomes a delete] → It is only proposed in a reviewed plan, marked `pruned: true`, guarded by the baseline match, and backed up as a private preimage.
- [Lost private state forgets prunes not yet applied, silently] → Fails toward keeping resources; documented in `sync --help` beside the lost-state text.
- [Plan order and preflight pairing become more complex] → One shared helper builds the expected item list for plan, preflight and apply; tests cover a plan that mixes entries and prunes.
- [Existing workspaces with tombstones stop loading] → Accepted breaking change; the error names the entry, and removing the tombstone keeps the same meaning when the ID is owned.
