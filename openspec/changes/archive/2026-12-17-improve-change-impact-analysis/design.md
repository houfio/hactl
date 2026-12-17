# Design

## Context

`sync/candidates.ts` selects exact paths before parsing. `sync/plan.ts` resolves
forward dependencies for selected writes, not unselected consumers. Whole-workspace
checks describe a different selection. `operations/evidence.ts` already handles
local and deployed documents but currently recognizes templates per lookup,
and Energy and registry assignments are local-only sources.

## Goals / Non-Goals

Give a removal or rename preview attributable evidence from the configuration
that would remain if the plan succeeded. Preserve existing checks and selection.
Do not predict runtime effects, automatically change consumers, introduce a
second planner, or support arbitrary config-entry exports.

## Decisions

### Collect only reference evidence

Extend typed kind hooks for deployed reference sources rather than widening
the stored document set used by text search and deployed YAML checks. Reuse
Energy normalization and registry field definitions. Prefer shared registry
lists with stable IDs over fetching each full editable document. Read only the
managed assignment fields; do not fabricate missing values. Distinguish no
preferences, unsupported sources and errors using explicit HA responses.

Keep the workspace path offline. Keep `related --references` output unchanged
apart from the additional sources and their coverage. Do not attach server
payloads, template text or secrets to evidence.

### Project before indexing

Use the existing plan and guarded input snapshots. Key consumers by kind and
resource ID, not path or display name. For a full push, replace selected writes
with their desired documents, including packages, registry assignments and Energy.
Drop deleted consumers including registry entries known to disappear. Leave
unselected documents deployed even if their local versions differ or are missing.
Lock-only refreshes and unlocks are not writes. Use deployed locations for live
consumers and managed file locations for selected replacements where reliable.

Process each surviving document once, indexing structured references and static
hits by target kind and ID. Compute coverage from survivors, not superseded
documents. Share a request-local index and coverage across removal rows, not
one reverse lookup per target. Preserve incomplete coverage where the target
set itself is uncertain. Do not mutate shared omissions when projecting rows.
Keep existing post-preview snapshot checks after all additional reads.

### Resolve identities separately from forward validation

Use kind-owned identity hooks with access to live data and the existing diff.
Reuse confirmed helper registry identities, script runtime entities and direct
services, editor registry identities for automation and scene, area/floor/label
IDs, orphan entity IDs, old IDs on entity rename, and integration removal lists.
Do not treat merely unlinked devices or retained Recorder statistics as removed.
Exclude identities that are known to survive the plan. Never treat a guessed
entity name, package activation or a component domain as a confirmed removal.
Report `unresolved_identity` when effects cannot be enumerated. Keep `sync.provides`
semantics independent: predicting newly available references is not the inverse
of inspecting an existing resource.

### Keep the scan opt-in

Use `--references` with `--dry-run` on push, delete and entity apply. Validate
flag combinations before input or network access. Only actual deletion or rename
rows receive `impact`, even when no matches exist. Preserve the outer array or
object and all existing fields, including `affected`, warnings and conflicts.
For a conflicting preview the projection is conditional on the proposed changes
succeeding; it does not say they may be executed.

Example impact for one removal:

```json
{
  "targets": [{"kind":"entity","id":"input_boolean.guest"}],
  "references": [{
    "target":{"kind":"entity","id":"input_boolean.guest"},
    "kind":"script","id":"arrival","path":"sequence[0].target.entity_id",
    "evidence":"literal"
  }],
  "coverage":{"source":"projected","documents":3,"complete":true,"unresolvedTemplates":0,"skipped":[]}
}
```

## Risks / Trade-offs

- Extra admin and SSH reads add latency. Skip them on ordinary previews and
  when no identities are at risk. Keep current concurrency and timeouts.
- Per-row coverage repeats some output but keeps existing JSON envelopes and
  makes each removal independently interpretable.
- The scan is a snapshot, not a transaction. Explain that concurrent changes,
  unsupported sources, automatic HA cleanup and dynamic templates limit inference.

## Migration Plan

No lock or workspace migration. Existing callers need not request the additional
preview data. Reverse lookup callers may see new consumers or required-read errors.
