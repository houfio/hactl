# Proposal

## Why

Repeated rules across specifications, overlapping resource abstractions and tests that can pass despite broken behaviour make changes harder to review. Simplify each layer in turn while the others still provide independent checks.

## What Changes

- Review all 17 active specifications first. Clarify ownership, remove repetition and preserve every behavioural obligation and meaningful example.
- Simplify resource contracts, lookup and filter translation without weakening type checks or changing iteration order.
- Share equivalent flag definitions, input validation, workspace checks and resource normalization. Remove unnecessary exports and indirection where doing so makes the call path easier to follow.
- Review the entire test suite for distinct regression value. Delete redundant and tautological checks, replace misleading assertions and consolidate repeated setup without obscuring the behaviour under test.
- Add concise specification, code and test guidance to `AGENTS.md`. Report changes in each area separately.
- Keep all existing CLI, Home Assistant and workspace behaviour. Do not introduce features, dependencies, migrations, line quotas or test-count targets.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. Edits to `openspec/specs/` are editorial only. `skip_specs: true` means no behavioural deltas, not that the specification review is skipped.

## Impact

Scope includes active specifications, resource definitions, CLI adapters, workspace helpers, tests and contributor guidance. Keep historical archives unchanged. No change to output, errors, help content, credentials, write behaviour or version 1 lockfiles. Use separate commits for specification edits, application changes, test pruning, guidance with verification, and the final archive.
