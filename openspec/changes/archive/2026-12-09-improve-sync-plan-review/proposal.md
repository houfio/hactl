# Proposal

## Why

`sync plan` is the review step before every write, but it is hard to read. Lists such as automation `actions` are compared by position, so inserting or splitting one step reports every later step as changed and hides what actually moved. And the output is always the full JSON review, so people reduce it by hand to counts like "3 creates, 6 unchanged" every time.

## What Changes

- Field changes in list values (such as `actions`, `triggers`, `conditions`, `sequence`, cards and views) are reported as inserted, removed, moved or changed elements, matched by content instead of index. Changes inside a matched element keep their nested path.
- **BREAKING** Plan review output for lists changes shape: a list difference is no longer a run of `path[index]` entries with `live`/`local` values.
- `hactl sync plan --summary` prints the plan ID, target, counts per outcome and per operation, and one line per entry (kind, ID, outcome, operation, blocked reason, number of field changes) instead of the field changes. The plan it saves is the same as without `--summary` and can be applied the same way.

## Capabilities

### New Capabilities

### Modified Capabilities

- `git-sync`: Plan review reports list changes by element and offers a summary form.

## Impact

Touches the sync plan review (`reviewChanges` and a new list diff next to `configDiff`) and `sync plan` help. `diff` and `apply --dry-run` keep their positional output. Private plan files, plan IDs, approval and apply are unchanged.
