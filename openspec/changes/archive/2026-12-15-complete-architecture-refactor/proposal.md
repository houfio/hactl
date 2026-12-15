# Proposal

## Why

The first pass extracted get, apply and sync, but the kind factory still builds get operations, editor and dashboard import the registry that imports them, and sync borrows its environment from get. Several commands still own both an HA protocol exchange and its terminal presentation. These edges make small changes hard to test in isolation.

## What Changes

- Make command adapters own Stricli and terminal I/O. Move remaining decisions, multi-step exchanges and result construction into directly callable functions.
- Break the registry cycles and give shared resource contracts a neutral home. Keep kind facts and typed hooks together.
- Enforce dependency direction in the existing check suite. Avoid new layers for simple forwarding functions.
- Preserve command behaviour, errors, help, connection lifetime and workspace bytes. CLI changes belong in a separate proposal.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This is an internal refactor only.

## Impact

Touches command adapters, resource definitions, operations, infrastructure interfaces and tests. No new runtime dependency, public SDK, storage migration or live write requirement.
