# Proposal

## Why

Some HA helpers expose an interactive form but no reproducible settings export. Let people and agents follow those forms without treating them as declarative documents.

## What Changes

- Add `flow available`, `start`, `options`, `show`, `submit` and `abort` for reviewed helper interactions.
- Keep HA menus, selectors, field errors and entry identities. Return a portable reference for the next invocation in the same context.
- Leave installed resources under `get`, not `flow`. No sync, automatic submission, credential flows or simulated previews.

## Capabilities

### New Capabilities

- `config-flows`: Supported handlers, step lifecycle, safe output and recovery.

### Modified Capabilities

- `cli`: Separate read-only handler discovery from stateful commands in help.

## Impact

New Commander group and authenticated HA HTTP operations. Complements helper discovery without depending on packages or storing sessions locally.
