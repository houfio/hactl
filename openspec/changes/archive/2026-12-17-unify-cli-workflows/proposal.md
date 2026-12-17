# Proposal

## Why

A search hit should be usable for inspection, dependency checks and editing without translating kind names or guessing which ID to pass. Today these conventions disagree, and finding unmanaged resources or checking deployed references requires piecing together multiple inventories.

## What Changes

- **BREAKING** Use singular kinds for `get`, `--kind` and `kind` for search, and editor IDs for `related automation|script|scene`. Keep runtime entity IDs for `traces` and `related entity`.
- **BREAKING** Use `--event-context` on logbook and traces, unit-bearing restart timeouts, and `restartRequired` on integration deletion. Remove old spellings without aliases.
- Extend ranked search to editor resources, helpers and dashboards. Offer explicit configuration text search and literal dependency inspection without printing configuration contents.
- Keep runtime health in `overview` (add pending update counts), deployed validation in `check` (optional reference checks), and read-only inventory discovery in `sync status --unmanaged`. Discovery never adopts items.
- Consolidate shared CLI syntax, resource exports, matching and reference rules. Keep operation-specific exceptions beside their commands. Add no top-level commands, context selectors, Git operations or audit command.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cli`: shared addressing, event context and duration conventions.
- `resources`: singular reads, canonical identities, filtered lists, editable exports and package source reads.
- `discovery`: search coverage, dependency evidence, identity resolution and runtime health.
- `diagnostics`: optional deployed reference validation and singular diagnostics reads.
- `git-sync`: opt-in unmanaged inventory without changing ordinary status.
- `apply`: share literal reference semantics and normalize integration deletion results.
- `activity`: use the event context selector for logbook and traces and the common timeout grammar for watch.
- `services`: align service reads and use the common timeout grammar for restart.
- `config-flows`: align follow-up instructions with singular reads.
- `connections`: update the token redaction scenario to use singular resource addressing.

## Impact

Update the command tree, kind declarations, read operations, validation, tests, README and built-in help together. Scripts using the old interface must change. No migration, new dependency, new HA write operation, workspace layout or lock format change. Explicit scans may require admin access and more HA reads than normal inspection.
