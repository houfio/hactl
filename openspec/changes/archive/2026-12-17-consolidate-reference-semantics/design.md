# Design

## Context

`dashboard.ts` already models the Recorder alternative on a single reference.
`unknownRefs` respects it, but `evidenceIndex` only indexes the primary kind.
`workspaceEvidence` and `desiredEvidence` also walk strings that the deployed
assignment readers never interpret. `sync/check.ts` re-extracts some references
already supplied by write preparation.

## Goals / Non-Goals

Give each field one meaning across supported workflows. Keep differences in
acquisition, provenance and blocking policy. No broader Jinja support, new
graph engine, generic identity service, new flags, caching or lock changes.
Finish and verify P1 before changing inspection lifetimes in P2.

## Decisions

1. Keep one structured reference with its existing alternative. In the reverse
   index, resolve the location once, then associate it with each supported key.
   Do not consume the next array offset for the second key. Splitting the
   reference during extraction would turn an OR into two required checks.
   No metadata requests are needed to decide which keys to index.
2. Let kind-owned document rules select eligible text, not the presence of
   braces in arbitrary metadata. Keep source strings for array positions and
   YAML locations even when template inspection is disabled. Reuse the same
   body selection and path mapping for editor documents, dashboards and
   packages where applicable. Preserve tag and alias omissions, package
   provider deferrals and the separate scope of `search --config`.
3. Use prepared references for forward checks where equivalent. Compare
   normalization, omitted fields and array paths first. Keep package checks
   separate from write validation. Remove redundant hooks only once all
   consumers use the same rule; no kind switches in engines.
4. Consolidate registry matching inside helper and editor kinds. Resolve
   ownership by platform and stable ID, never title. Reuse confirmed matches
   for discovery, validation and removals; keep allowed creation predictions
   separate. An editor script's direct service does not depend on a registry
   match. Do not let a missing match make a readable storage item uneditable.

## Risks / Trade-offs

- More reverse matches can be mistaken for more failures. Document the
  distinction in `related` and statistic help; keep `issues` separate.
- Reusing normalized documents can lose provenance. Compare semantic targets
  across representations and check locations separately, including duplicates.
- Abstractions can cost more than they remove. Record production and test
  deltas separately; aim for neutral or negative production growth and justify
  exceptions by the specific correctness rule they protect.
