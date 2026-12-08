# Design

## Context

`homeassistant.restart` first checks the configuration and raises when it is invalid, which HA returns as a call error. Otherwise HA schedules the shutdown, may or may not answer the call, and closes every connection. While starting, HA accepts WebSocket connections before it has finished, and `get_config` reports `state` (`NOT_RUNNING`, `STARTING`, `RUNNING`).

## Goals / Non-Goals

**Goals:**
- Exit 0 only when a new HA process is running, and fail clearly otherwise.

**Non-Goals:**
- Restarting into safe mode, restarting the host, Supervisor or apps, reloading instead of restarting, and changing how `call` handles unanswered calls.

## Decisions

- **A dedicated command, not a special case in `call`.** `call` reports state changes attributed to the call, and a restart has none; a separate command can document its own output and timeout. Alternative: make `call homeassistant.restart` wait; rejected because one service would then behave unlike every other.
- **Proof of a new process.** Success requires that the original connection closed after the call and that a later connection reports `RUNNING`. Seeing `RUNNING` without a prior disconnect does not count, so the old process cannot be mistaken for the new one.
- **Polling.** After the disconnect, reconnect every 2 seconds; connection errors during the wait are expected and not reported. `STARTING` keeps waiting. The deadline covers the call, the disconnect and the startup.
- **Refusal.** A call error before the disconnect fails with `ha_error` and HA's message. That covers the invalid-configuration refusal, so the command never claims a restart that did not happen.
- **Output.** `seconds` runs from sending the call to the first `RUNNING` answer; `version` comes from the new process's `get_config`.

## Risks / Trade-offs

- [HA never comes back, for example after a broken custom component] → `timeout` names the last observed state and hints at `hactl logs` once HA answers again.
- [Another client restarts HA at the same time] → Indistinguishable from this restart; the command still reports a verified new process.
