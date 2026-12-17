# Proposal

## Why

An empty push preview hides unchanged documents, including consumers of a helper about to be removed. Maintainers also need to find references outside stored JSON and ship one independent fix without deploying every pending edit.

## What Changes

- Reject missing editor blocks and invalid execution modes in shared preflight. Check structured package consumers in workspace reports, expose activation uncertainty and give actionable diagnostics without source excerpts.
- Include local registry assignments and distinguish ordinary Jinja calculations from unresolved dependency lookups.

- Add `check --workspace [--references] [--strict]` to report problems across the intended workspace, not just changes. Include file locations, collect independent issues and distinguish deferred activation checks from passes.
- **BREAKING** Replace the array from `related <kind> <id> --references` with evidence and coverage. Scan deployed storage and, where configured, managed package sources. Add `--workspace` to inspect local files instead. Recognize static template uses without rendering Jinja or treating uncertain matches as write blockers.
- Allow `sync push <kind> [id]` with the same addressing as targeted pull, including preview. Only the selected operation contributes planned changes or updates the lock. Never deploy dependencies implicitly.
- Document the difference between impact discovery, complete validation and a scoped preview in installed help.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `diagnostics`: read-only workspace reports, strict failures and validation limits.
- `discovery`: source selection, static evidence, locations and incomplete coverage.
- `git-sync`: scoped planning, dependency resolution and single-item writes.

## Impact

Share workspace reads, kind hooks, reference lookups and preflight between commands. Consumers of reverse references must read `references` and inspect `coverage`. Deployed package inspection can involve read-only SSH; workspace discovery needs no connection. No lock migration, Git operations, automatic activation or new top-level command.
