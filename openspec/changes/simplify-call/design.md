# Design

## Context

`call` sends `call_service` over WebSocket after subscribing to `state_changed`, then filters events by context and expanded targets for `--wait` seconds. HA's REST endpoint `POST /api/services/<domain>/<service>` blocks until the service finishes and returns the states that changed meanwhile; with `?return_response` it returns `{ changed_states, service_response }`.

## Goals / Non-Goals

**Goals:**
- One request per live call, and output taken directly from HA.

**Non-Goals:**
- Reporting changes a device makes after HA answers; `watch --until` covers that.

## Decisions

- **Use the REST endpoint for live calls.** It returns the changed states without a subscription. The service list and target checks still use the existing WebSocket reads before the call. Alternative: keep WebSocket `call_service` and drop change reporting entirely; rejected because the changed states are useful and free.
- **Print HA's attributes unchanged.** No diff against an earlier state, since hactl no longer reads one. Output is larger for entities with many attributes, but exact.
- **Keep target expansion only for `--dry-run`.** Group, scene and domain-scoped area matching stays in one place used by the preview.
- **Timeouts.** The REST call opts into the existing `timeout` mapping for unanswered requests, so an unanswered call still reports that it was sent.

## Risks / Trade-offs

- [Slow devices report after HA answers, so output can be `[]` although the call worked] → Help says so and shows `hactl watch --entity <id> --until <state>`.
