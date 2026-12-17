# Proposal

## Why

A workspace can pass validation because it fixes a consumer locally, yet a targeted deletion leaves the old consumer running. Users need to see which references survive the selected operations, not just the final state of all local files.

## What Changes

- Extend deployed reverse discovery to include managed Energy preferences and registry assignments. Report missing source coverage and fail on required read errors.
- Add opt-in `--dry-run --references` to `sync push`, `delete` and the existing `apply entity` rename path. Report references to disappearing identities from the projected configuration, distinguishing structured uses from static template evidence.
- Preserve ordinary preview costs, selection boundaries, write rules and JSON envelopes. Do not cascade, rewrite references, infer runtime identities from names or manage config-entry helpers.

## Capabilities

### New Capabilities

### Modified Capabilities

- `discovery`: Deployed source coverage and shared projected evidence.
- `apply`: Direct deletion and entity rename preview options and impact output.
- `git-sync`: Evaluate the exact push selection against deployed consumers.

## Impact

Kind hooks, evidence collection, preview planning, built-in help and tests. The optional scan can require admin access and configured SSH. No new dependencies, persistent cache, lock changes or automatic deployment actions.
