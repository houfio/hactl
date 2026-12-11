# Proposal

## Why

`hactl call` tracks the effect of a call itself: it subscribes to state changes, expands groups, scenes and area, device, floor and label targets, matches changes by domain, and waits `--wait` seconds. That is three requirements and a lot of code for something HA already does: its REST service endpoint returns the states that changed while it handled the call. Waiting for a slow device is already covered by `hactl watch --until`.

## What Changes

- **BREAKING** `hactl call` prints the states HA reports as changed while handling the call, as `{ id, state, attributes }`, instead of tracking changes over a WebSocket subscription. Changes a device reports after HA answered are not included.
- **BREAKING** Remove `--wait`.
- `--dry-run` keeps previewing the targeted entities.
- Consolidate the `services` requirements: call failures, targets and response data each become one requirement, and the list bounds rule is left to the shared `get` rule.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `services`: `call` output comes from HA's own changed-state list, `--wait` is removed, and the requirements are consolidated.

## Impact

- Code: `src/commands/call.ts` drops the event subscription, member expansion for live calls and the wait timer; `src/commands/service.ts` keeps target expansion for `--dry-run`.
- Tests: `tests/call.test.ts`.
- Fifth change; depends on `unify-writes-under-apply` (response handling in `call`).
