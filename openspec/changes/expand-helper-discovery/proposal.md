# Proposal

## Why

Users should find helpers without first knowing which HA API manages them. A helper may own several entities or have none while setup fails.

## What Changes

- **BREAKING** Expand `get helpers` beyond nine storage domains, replace `entity` with `entities`, expose source and domain, and allow inspecting read-only helpers. Counts can increase.
- Add `--domain` and `--search`, entity-to-entry links and options support on integration details.
- Share all-word matching between ranked search and collection filters. Expand entity matching to include both area names and integrations.
- Keep declarative writes and sync limited to existing editable helper documents. No second helper collection.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `resources`: Discover HA-classified helpers and follow native IDs.
- `discovery`: Align searchable fields across ranked results and native collections.
- `apply`: Distinguish inspectable helpers from editable storage targets.

## Impact

Helper, entity and integration readers, help and typed HA reads. No diagnostics downloads, flow starts, new sync kinds or automatic changes to tracked files.
