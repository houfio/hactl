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

1. **Two-pass element matching per list.** First the longest common subsequence of elements with equal canonical JSON anchors the unchanged ones. Inside each gap between anchors, a second subsequence pass pairs elements of the same shape. A shape is the value type, and for objects the first discriminating key present with its value (`action`, `service`, `type`, `condition`, `trigger`, `platform`), else the first step key present (`variables`, `delay`, `wait_template`, `wait_for_trigger`, `choose`, `if`, `repeat`, `parallel`, `sequence`, `event`, `scene`, `stop`), else the sorted key set without `alias`, `id`, `enabled` and `continue_on_error`. Adding or changing an alias therefore never changes a shape. Paired elements are diffed recursively; the rest are `inserted` or `removed`. Alternative: positional pairing within gaps; rejected because splitting one step still shifts the pairing. Alternative: a generic similarity score; rejected as harder to predict and explain in help.
2. **Moves.** An element removed in one gap and inserted, with equal content, in another becomes one `moved` entry. Only equal content moves; a changed and moved element shows as removed and inserted.
3. **Entry shape.** `path` always uses local indexes and `livePath` live ones, and `live`/`local` always hold values: `{ path, change: "inserted", local }`, `{ livePath, change: "removed", live }`, `{ path, livePath, change: "moved" }`. Changes inside a paired element stay `{ path, live, local }`, plus `livePath` when it differs from `path`. Field changes outside lists keep their current shape. Values are redacted as today, including the credential-key context of the enclosing field. Alternative: keep `path[index]` and add an op field; rejected because one index cannot name both sides.
4. **Summary** reuses the same planning run and prints a reduced view, so the saved plan, its ID and approval are identical with or without `--summary`. The output is `{ planId, context, url, note, counts: { outcomes, operations }, outcomes: [{ kind, id, outcome, operation?, blocked?, changes }] }`, where counts are objects keyed by outcome and operation, omitting zeros, and `changes` is the number of field change entries (for components, files added, changed and removed).

## Risks / Trade-offs

- [Quadratic subsequence cost on long lists] → Lists in HA bodies are short; when a gap has more than 10,000 element pairs, fall back to positional pairing beyond it, noted in help.
- [Shape pairing picks the wrong partner among several similar steps] → Within a shape, pairing keeps order, and the result is still a correct description of the difference, only less minimal.
