# Proposal

## Why

Inspecting many records can download the same registry once per item. Package discovery also repeats remote layout reads, so a small workspace can spend most of its inspection time waiting for SSH.

## What Changes

- Implement after `consolidate-reference-semantics`. Reuse P1's interpretation of identities and references, changing only how inspection obtains the data.
- Share identical inventory and dashboard metadata reads within one inspection. Keep distinct bodies, validations, mutation guards and verification reads independent.
- Reuse verified package layout information during discovery. Evaluate bounded batching only if it simplifies the implementation without weakening checks.
- Protect the improvement with request budgets and tests for drift and failed reads.

## Capabilities

### New Capabilities

### Modified Capabilities

- `git-sync`: Bound repeated inspection requests while preserving freshness across inspection, execution and verification.

## Impact

HA readers, registry and dashboard kinds, sync and workspace planning, package discovery and tests. No persistent cache, SSH connection manager, dependency, CLI change, output change or lock migration.
