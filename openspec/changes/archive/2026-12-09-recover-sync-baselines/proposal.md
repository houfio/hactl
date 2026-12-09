# Proposal

## Why

Baselines live in hactl's private state folder, outside the workspace and Git. In a fresh checkout, on another machine, or after that state is lost, the workspace has to be enrolled again and starts without baselines. Every existing entry then plans as divergent with "existing config must be adopted", while `sync adopt` refuses because the manifest entry already exists and `sync pull` refuses because there is no baseline. The only way out is to remove the entries from the manifest and adopt them again, and the help does not say what happens.

## What Changes

- An entry without a baseline whose local body semantically matches HA plans as `converged`, and an approved apply records the baseline without writing to HA, as for any converged entry.
- `hactl sync adopt <kind> <id> --overwrite` adopts an existing manifest entry without a baseline: it replaces the local body with HA's and records the baseline, keeping the entry's path. It refuses entries that have a baseline; those use `sync pull`.
- Entries without a baseline whose local body differs from HA stay divergent; the blocked reason names both ways out: make the bodies match and apply, or `sync adopt --overwrite`.
- Tombstones without a baseline still grant no ownership and stay refused.
- `sync enroll --help` and the `sync` overview state where baselines live, that a new checkout or lost state needs enrollment again, and how the entries are then re-baselined.

## Capabilities

### New Capabilities

### Modified Capabilities

- `git-sync`: Unbaselined entries can converge, adopt can overwrite an unbaselined entry, and help describes lost state.

## Impact

Touches planning (`planSync`), apply's converged handling, `exportConfig` and the `sync enroll`, `sync adopt` and `sync plan` help. No change to state layout or manifest format.
