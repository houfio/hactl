# Design

## Context

Plan review field changes come from `configDiff`, which walks objects by key and arrays by index, then names the sides `live` and `local`. Bodies are normalized and redacted before diffing. Editor configs, dashboards and helpers all go through this path; component trees have their own file lists.

## Goals / Non-Goals

**Goals:**
- A list change that a person can verify by reading, for every list in a body, at any depth.
- A short review form for people and agents that only need the outcome.

**Non-Goals:**
- Changing `diff`, `apply --dry-run` or `rollback` output.
- Text or table output; hactl prints JSON everywhere and the summary stays JSON.
- Diffing inside strings, such as templates.

## Decisions

1. **Two-pass element matching per list.** First the longest common subsequence of elements with equal canonical JSON anchors the unchanged ones. Inside each gap between anchors, a second subsequence pass pairs elements of the same shape: the same value type, and for objects the same sorted key set plus the value of a discriminating key when present (`action`/`service`, `type`, `condition`, `trigger`/`platform`). Paired elements are diffed recursively; the rest are `inserted` or `removed`. Alternative: positional pairing within gaps; rejected because splitting one step still shifts the pairing. Alternative: a generic similarity score; rejected as harder to predict and explain in help.
2. **Moves.** An element removed in one gap and inserted, with equal content, in another becomes one `moved` entry. Only equal content moves; a changed and moved element shows as removed and inserted.
3. **Entry shape.** List entries are `{ path, change: "inserted", local: <index>, value }`, `{ path, change: "removed", live: <index>, value }`, `{ path, change: "moved", live: <index>, local: <index> }`; nested changes inside a paired element keep `{ path, live, local }` with local indexes in `path`, plus `livePath` with live indexes when the two differ. Values are redacted as today. Alternative: keep `path[index]` and add an op field; rejected because one index cannot name both sides.
4. **Summary** reuses the same planning run and prints a reduced view, so the saved plan, its ID and approval are identical with or without `--summary`. Counts are objects keyed by outcome and operation, omitting zeros.

## Risks / Trade-offs

- [Quadratic subsequence cost on long lists] → Lists in HA bodies are short; cap the second pass at a few thousand element pairs and fall back to positional pairing beyond it, noted in help.
- [Shape pairing picks the wrong partner among several similar steps] → Within a shape, pairing keeps order, and the result is still a correct description of the difference, only less minimal.
