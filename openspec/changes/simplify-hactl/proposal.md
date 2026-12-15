# Proposal

## Why

The redesign separated workflows from terminal I/O but introduced overlapping registry views, generic adapters and repeated checks. The test suite also contains assertions that can pass when the behaviour they claim to protect is broken.

## What Changes

- Simplify resource contracts, lookup and filter translation without weakening type checks or changing iteration order.
- Share equivalent flag definitions, input validation, workspace checks and resource normalization. Remove unnecessary exports and indirection where doing so makes the call path easier to follow.
- Review the entire test suite for distinct regression value. Delete redundant and tautological checks, replace misleading assertions and consolidate repeated setup without obscuring the behaviour under test.
- Add concise code economy and test selection guidance to `AGENTS.md`. Report measured application and test changes separately.
- Keep all existing CLI, Home Assistant and workspace behaviour. Do not introduce features, dependencies, migrations, line quotas or test-count targets.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. The existing specifications remain the acceptance criteria for the refactor.

## Impact

Primarily affects resource definitions, CLI adapters, workspace helpers, tests and contributor guidance. No change to output, errors, help content, credentials, write behaviour or version 1 lockfiles. The implementation and archive will be separate commits after this proposal.
