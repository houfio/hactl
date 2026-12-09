# Design

## Context

Enrollment, baselines, plans and journals live in the private `sync/` state folder, keyed by the canonical workspace path. Planning treats an existing live config without a baseline as divergent ("existing config must be adopted"). `exportConfig` refuses adopt for an existing manifest entry and pull for an entry without a baseline. Apply already advances the baseline of an approved converged entry after rechecking both sides.

## Goals / Non-Goals

**Goals:**
- Recover from a fresh checkout or lost state without editing the manifest.
- Keep ownership explicit: a baseline is only recorded by an approved apply or an explicit adopt.

**Non-Goals:**
- Storing baselines in the workspace or exporting and importing state.
- Pushing a differing local body over an unbaselined live config; that would overwrite HA without a known prior state.

## Decisions

1. **Matching bodies converge.** With no baseline, local equal to live is the same evidence a converged entry gives, so it reuses the converged path: the plan proposes no write and apply records the baseline after the usual recheck. Alternative: a dedicated `sync rebaseline` command; rejected because the plan and approval already show and guard exactly this.
2. **Differing bodies need an explicit choice.** `adopt --overwrite` takes HA's side; Git keeps the replaced local body, so taking the local side afterwards is an edit and a local-only plan. Alternative: let apply push the local body; rejected because it overwrites HA with no baseline to tell drift from intent.
3. **`--overwrite` only without a baseline.** With a baseline, pull already covers HA-only drift and refuses to replace local edits; letting overwrite bypass that would remove the guard.
4. **Tombstones stay unowned.** A tombstone without a baseline cannot converge (HA is present), so the existing rule keeps refusing it.

## Risks / Trade-offs

- [A fresh checkout re-baselines entries on an instance that was edited meanwhile] → Only entries equal to HA converge; any difference stays blocked and visible in the plan.
