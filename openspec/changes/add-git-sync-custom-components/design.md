# Design

## Decisions

- Use the canonical relative tree path as the workspace body location, and validate every path through both the workspace ownership and standalone transfer boundaries. Reject overlapping directory ownership or overlap with file bodies, including through aliases. Hash each approved input's captured manifest and bytes alongside the workspace ownership digest. Bind the resolved local SSH target and config view to enrollment so a local switch cannot redirect an approved write; recheck current allowlisting at dispatch.
- Reuse the standalone exact file manifest for drift and preconditions; source code has no separate normalized comparison. Use the base workflow's safe local intents and interrupted-operation recovery for trees. Confirm missing trees separately from failed reads and do not infer tombstones.
- Use private sync preimages and journal outcomes, not standalone backup IDs. Carry forward any known restart requirement even when a later operation fails; when dispatch is unresolved, indicate that files might have changed rather than claiming verification. Keep config check and restart explicit.
