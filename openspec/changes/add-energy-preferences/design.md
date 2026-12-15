# Design

## Context

Depends on `unify-apply-semantics`. HA Core 2026.12.2 `components/energy/websocket_api.py` accepts four list fields. `EnergyManager.async_update` in `components/energy/data.py` preserves omitted keys but replaces supplied lists. A direct pass-through would leave stale settings. Later schemas expose additional sections, including heat and fixed costs.

## Goals / Non-Goals

Reproduce managed Energy preferences, not Lovelace cards, recorded history or sensor configuration. No resource deletion, server-version guessing, deep merge or general singleton framework.

## Decisions

- Register `energy` via `defineKind` with a typed singleton descriptor giving the fixed ID and root filename. Resolve omitted IDs only for singletons. Keep the existing ID-bearing plan, JSON and lock contracts. Validate the exact path without scanning the workspace root as a resource folder.
- Read `energy/get_prefs`. Only its explicit missing-prefs response means absent. Unknown command, authorization failures, malformed results and disconnects cannot authorize creation. Do not fabricate a clean lock for an uninitialized dashboard.
- Use one canonicalizer for file and live forms. Normalize absent managed sections to empty lists, preserve list order and strip only reproducibly derived grid/battery `stat_rate` values when `power_config` supplies them. Preserve independent rate fields. Reject unsupported managed shapes instead of dropping nested fields. Never include unknown top-level HA sections in a save.
- Diff the entire form, identifying removed sources and consumers by their statistic IDs where available. Submit **all four** lists through `energy/save_prefs` on a changed write, including empty lists. Treat an unsupported server schema as a failure rather than retrying with fewer keys. Verify via a separate `energy/get_prefs`, not the save response. Preserve `--if-hash` and sync preconditions.
- Scope omission to document contents. `{}` intentionally clears managed preferences; a missing file is not a reset. Use the protected missing-file policy and offline forget. A statistic ID may be external or historical, so entity registry membership is not a validity test.

## Risks / Trade-offs

Replacing lists exposes accidental omissions. Show the full export workflow and preview removals. Compatibility is limited to the four managed sections: report other names on get and preserve their values server-side. Do not claim support for every HA version or normalize unknown data silently.

## Migration Plan

Warn users to inspect existing `energy.yaml` before their first push. Keep v1. An older client may reject the new kind: preserve a copy outside managed paths and forget it using a capable client before downgrading. Forgetting does not restore earlier preferences.
