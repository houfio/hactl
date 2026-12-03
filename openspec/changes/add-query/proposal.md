# Proposal

## Why

`call` both reads and changes: statistics, calendar events, forecasts and to-do items are only available as service calls, so allowing an agent to read them also allows every action.

## What Changes

- New `hactl query <service>`: runs a service that does nothing but return data, which HA marks as requiring a response, and prints that data. It refuses every other service.
- **BREAKING**: `hactl call` refuses those services and points to `query`.
- `call --response` stays for services whose response is optional, such as scripts.
- The command name now tells whether the instance can change, and the top-level help says so.

## Capabilities

### New Capabilities
- `queries`: reading data through services without being able to change the instance.

### Modified Capabilities
- `services`: `call` no longer runs services that require a response.

## Impact

- New `src/commands/query.ts`, sharing target and data handling with `src/commands/call.ts`; `src/app.ts`, `src/errors.ts`, `get services` help, README.
- Home Assistant: the `get_services` and `call_service` WebSocket commands.
- No new dependencies.
