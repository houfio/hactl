# Design

## Context

`defineKind` already binds a singular name to read, write and sync capabilities. `get` alone routes by plural, which is also used for some workspace paths. Editor summaries distinguish `id` from `entity`; HA's relationship API uses the latter. The current search sees only seven inventories. The apply engine already extracts literal references with paths, while `check` calls HA's deployed YAML validator.

## Goals / Non-Goals

**Goals:** Pass a search hit to `get` without translation. Share resource identity and reference semantics across workflows. Keep expensive body scans explicit and preserve the cheap, non-admin path to ordinary discovery.

**Non-Goals:** No alias period, bulk adoption, generic filesystem scan, local candidate validation, template evaluation, new profile selector or change to write policy. A successful scan cannot prove the absence of dynamic dependencies.

## Decisions

1. **Separate command names from storage.** Register reads by `name`; keep explicit storage folders in sync declarations. Remove plural routing and its extra uniqueness check, not folder validation. Change help, hints and JSON projections at their source, not with a global output rewriter. Native flow `type`, event `context` and HA wire keys are unrelated to these CLI changes.
2. **Translate IDs at kind boundaries.** Editor kinds map config IDs to runtime IDs and back using the same state metadata as `get`. Extend the typed relationship hook rather than guessing by prefix. Normalize HA relationship results before grouping; keep unaddressable runtime records as entities. A missing or ambiguous mapping must not target an arbitrary resource.
3. **Keep discovery costs visible.** Reuse per-session reads and kind summary projections. Editor list enrichment currently fetches a body per row; avoid that for ordinary search. Verify only candidate editor hits before returning them, continuing past YAML-only matches. Restrict selected kinds before reads. Use bounded concurrency for body reads, not one request per document in parallel. Keep partial results off stdout on failure.
4. **Share one live document traversal.** Let participating kinds enumerate inspectable IDs and supply stored documents through typed hooks. Use it for `search --config`, `related ... --references` and `check --references`. Search text is not dependency evidence: walk string values for search, use existing reference rules and kind-specific extraction for exact matches. Return paths and identifiers, not snippets. Only `check` compares references to the live ID sets; sync retains its planned creates/deletes. Do not conflate a refused read with a missing document.
5. **Separate runtime signals from deployment gates.** Count active update entities from the states already fetched by overview. Keep the HA YAML check first and unchanged by default. Opt into reference validation because it costs extra reads and has narrower coverage than HA's YAML check. Preserve strict warning handling.
6. **Reuse workspace identity, not push planning.** For unmanaged discovery, subtract workspace files and lock identities from live pull candidates, including renamed registry IDs. Reuse safe workspace resolution and read-only access; do not take ownership, create directories or require a prior pull. Restrict file-backed inventories to explicit selection so ordinary discovery never starts SSH.
7. **Share syntax, not unrelated semantics.** Reuse the positive duration parser and long-duration timer for restart and watch. Recorder offsets can still be zero; watch's state condition is not a time window. Keep timeout outcomes with their respective operations.

## Risks / Trade-offs

- Additional inventories may be slow or privileged. Limit scans by kind where applicable, document coverage, and test request counts and denial paths.
- A template string may contain an ID without referring to it. Text search can find it; dependency and validation results must not assert it.
- A workspace can change during discovery. Treat status as an observation, never authorization for a subsequent pull or push.

## Migration Plan

Ship the breaking interface together. Replace plural `get` routes with singular kinds, `search --type` and hit `type` with `--kind` and `kind`, event filters with `--event-context`, and `restart --timeout 60` with `--timeout 60s`. Read `restartRequired` instead of `requireRestart`. Use editor `id` for related editor targets and `entity` for traces. Update callers and examples; do not rewrite saved data. Rollback pairs the previous CLI and invocation syntax; neither direction changes the v1 lock.
