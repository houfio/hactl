# Proposal

## Why

`hactl call homeassistant.restart` fails with `timeout` even when the restart succeeds, because HA drops the connection instead of answering. Scripts and agents then have to poll by hand to learn whether HA came back. A restart is a routine step after configuration changes and deserves a command that reports the actual outcome.

## What Changes

- Add `hactl restart`: it asks HA to restart, waits for the connection to drop, reconnects until HA reports it is running, and exits 0 with `{ restarted: true, seconds, version }`.
- `--timeout <seconds>` bounds the wait (default 300).
- When HA refuses because the configuration is invalid, the command fails with `ha_error` carrying HA's message, and HA keeps running.
- `hactl call homeassistant.restart` keeps failing with `timeout`, now with a hint naming `hactl restart`.

## Capabilities

### New Capabilities

- `restart`: Restarting HA and waiting until it runs again.

### Modified Capabilities

- `services`: The unanswered-call hint for `homeassistant.restart`.
- `cli`: `restart` is listed among the commands that can change the instance.

## Impact

New command using the existing WebSocket session, `call_service` and `get_config`. No SSH or Supervisor. Restarting the host or Supervisor stays out of scope.
