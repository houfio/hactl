# Proposal

## Why

The installed CLI documents most operations, but the hand-written index misses newer capabilities, long group pages bury the commands, and wrapped examples can change meaning when copied. Humans and agents should be able to find and safely use the right operation with only the binary.

## What Changes

- Generate a one-entry-per-line workflow index from registered commands, retaining setup, effects, scripting conventions and safe next steps.
- Put child navigation before group reference material. Combine resource capabilities and child listings. Put leaf examples and options before detailed output, behaviour and recovery guidance.
- **BREAKING** Use only long-form options. Replace `--help-all` and `-H` with standalone root `--errors`. Remove `-h`, `-v` and implicit nested `help` commands; use `--help` at any level and `--version` at the root.
- Direct usage errors to the relevant help page. Keep stable diagnostics and exits.
- Verify rendered examples and discovery paths offline. Document the installed-help rule in project guidance and correct the README's error reference without adding walkthroughs.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cli`: Offline help, command navigation, example integrity, error lookup and recovery.
- `apply`: Use only `--help` for contextual apply and delete guidance.
- `git-sync`: Use only `--help` for contextual pull guidance.

## Impact

Changes Commander setup, shared help formatting, command and resource descriptions, diagnostic text and offline tests. No changes to HA operations, resource identities, data formats or workspace state. No new dependency, separate manual, agent skill or skill installer. Evaluate the need for a workflow skill after testing unaided discovery.
