# Proposal

## Why

`hactl` can read a Home Assistant instance but cannot act on it. Turning on a light, running a script or triggering an automation are all service calls, and later maintenance commands (`reload`, `restart`) are thin wrappers over them. Knowing which services exist and what fields they take is what makes calling them practical, so discovery ships with the call.

## What Changes

- New `hactl call <domain>.<service> [--entity] [--area] [--device] [--data] [--response] [--wait <seconds>]`: calls a service on the active context over WebSocket, waits for the targeted entities (including group and scene members) and others HA attributes to the call to report back, and prints the states that changed, as `[{ id, state }]` sorted by `id`. `--wait` sets how long it waits (default 2, no maximum, `0` returns as soon as HA replies). With `--response` it prints the service's response data instead.
- `--entity`, `--area` and `--device` are repeatable targets and take the same ids `hactl get` prints. `--data` is a JSON object of the service's other fields.
- New `hactl get services [id] [--domain]`: lists services (`domain.service`) from HA, or one service in full with its fields and whether it returns response data.
- The WebSocket transport gains command parameters and event subscriptions; a service call that HA rejects maps to `ha_error` with HA's message, an unknown service to `not_found`.
- `hactl get` help lists `services` too.

Out of scope: waiting until a device reaches a particular state, and confirmation prompts.

## Capabilities

### New Capabilities

- `services`: calling a service with `hactl call`, and discovering services and their fields with `hactl get services`.

### Modified Capabilities

- `resources`: `hactl get` help lists `services`.
- `connections`: WebSocket commands may carry parameters and subscribe to events, under the same URL, token, timeout and error rules.

## Impact

- New source: `src/commands/call.ts`, `src/commands/get/services.ts`, parameters and subscriptions in `src/ws.ts`, a services schema and mapper in `src/resources.ts`.
- `src/app.ts` gains the `call` route.
- `README.md`: a section for `hactl call` and `get services`.
- No new dependencies and no new error codes.
