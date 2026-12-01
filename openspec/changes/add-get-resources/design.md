# Design

## Context

`hactl` talks to HA over HTTP (`src/ha.ts`, `/api/config` only) and SSH (`src/ssh.ts`). Commands resolve the active context and token with `resolveActiveContext`, and get their outside world (`fetch`, `ssh`, keychain) from the injected `HactlContext`, which tests fake. See `proposal.md` for why, and the `resources` and `connections` delta specs for the required behavior.

## Goals / Non-Goals

**Goals:**
- A WebSocket client that later read commands reuse unchanged.
- The joins between states and registries live in pure functions, testable without a socket.

**Non-Goals:**
- Subscriptions or long-lived connections; every command opens, asks, and closes.
- A table output; JSON only, like the `ctx` commands.

## Decisions

### Everything over one WebSocket

`get entities` needs states, the entity registry and the device registry. States are also available over WebSocket (`get_states`), so all three come from one connection instead of mixing REST and WebSocket. `ctx verify` keeps its REST call.

| Command | WebSocket commands |
|---|---|
| `get entities [id]` | `get_states`, `config/entity_registry/list`, `config/device_registry/list` |
| `get devices [id]` | `config/device_registry/list` |
| `get areas [id]` | `config/area_registry/list` |

A single id reads the same lists and picks one item. That keeps one code path; HA's per-item commands would still need the device registry for the area fallback.

- Alternative considered: REST `/api/states` plus WebSocket for the registries. Two transports and two failure paths for one command, with nothing gained.

### WebSocket client

`openHa(context, token, connect)` returns a session with `send(type)` and `close()`:

```
connect(wss://<host>/api/websocket)
  <- auth_required
  -> { type: 'auth', access_token }          token.reveal() only here
  <- auth_ok -> ready | auth_invalid -> unauthorized
  -> { id: n, type }                          ids count up per session
  <- { id: n, type: 'result', success, result | error }
```

- The URL is `baseUrl(context)` with `http` replaced by `ws`, plus `/api/websocket`.
- Connecting and every command each have a 10-second timeout; a timeout, a socket error or an early close is `unreachable`, as for HTTP.
- `success: false` becomes `ha_error` with the command type and HA's `error.message`.
- Commands are sent together and awaited with `Promise.all`; replies are matched by `id`.
- `HactlContext` gains `connect(url) => WebSocketLike`, a minimal interface (`send`, `close`, `onmessage`, `onerror`, `onclose`, `onopen`) that Node's global `WebSocket` satisfies. Tests pass a fake that scripts HA's side of the conversation.

### Registry shapes and joins

`src/resources.ts` holds arktype schemas for only the fields hactl reads (unknown fields allowed, since HA adds fields), and pure functions:

- `toEntities(states, entityRegistry, deviceRegistry, { all })`: union of states and registry entries, keyed by `entity_id`; disabled registry entries are included only with `all`. `area` = entity `area_id` ?? device `area_id`. `name` = registry `name` ?? `original_name` ?? the device's name (when `has_entity_name` is set, which marks a device's main entity) ?? `attributes.friendly_name` (YAML-only entities). This follows HA 2026.11's naming model: each thing is named once for what it is and context (device, area) is added where it is shown; `friendly_name`, which combines device and entity names, is being deprecated. `integration` = registry `platform`.
- `toDevices(deviceRegistry)`: `name` = `name_by_user` ?? `name`; `integrations` = the unique first elements of `identifiers`, sorted.
- `toAreas(areaRegistry)`: `id` = `area_id`, `floor` = `floor_id`.

Each returns full objects; the commands pick summary fields for lists, filter, sort by `id`, and leave out `undefined` and `null` values.

### Commands

`src/commands/get/` holds a route map and one file per resource, each taking an optional id positional and its filter flags. An unknown id raises `NotFoundError` (`not_found`) with no hint.

## Risks / Trade-offs

- [Large instances return big registries] → Three lists of a few thousand items are fine for a CLI call; no paging in HA's API to use anyway.
- [Registry fields change between HA versions] → Schemas only require the fields hactl reads and ignore the rest; a missing required field is `ha_error`.
- [Node's `WebSocket` follows no redirects and has no custom headers] → Not needed: auth is in-band, and the URL is the context's own.
