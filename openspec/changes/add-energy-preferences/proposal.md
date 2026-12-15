# Proposal

## Why

The built-in Energy dashboard is not a Lovelace dashboard. Users cannot review, reproduce or version its sources and individual consumption settings with the existing dashboard kind. Adding one device also risks replacing a complete list.

## What Changes

- Add `get energy`, `apply energy --file <path|->` and ID-free Energy sync targets. No delete operation.
- Depend on `unify-apply-semantics`. Both apply and sync replace the complete managed configuration. Omitted managed lists become empty; `{}` clears all four. Preview removals, guard changes by hash and verify with a fresh read.
- Distinguish disabled Energy, never-configured preferences and explicit empty lists. Start with the four sections supported by HA Core 2026.12.2; preserve newer unknown sections rather than silently dropping them.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `resources`: singleton read, canonical file form and discovery.
- `apply`: ID-free input, section replacement and verification.
- `git-sync`: root file, identity, ordering and protection against accidental reset.
- `cli`: singleton help and a safe edit workflow.

## Impact

One registered kind, limited singleton routing and workspace support, help, tests and documentation. Reuse existing WebSocket, apply and sync mechanisms. No SSH, new dependency or lock migration. A pre-existing root `energy.yaml` becomes a push candidate; document this before release.
