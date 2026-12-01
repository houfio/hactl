# Design

## Context

`hactl` reads over WebSocket (`src/ws.ts`, `readHa`) and over REST for `/api/config` (`src/ha.ts`, a private `getJson`). Commands resolve the active context and token with `resolveActiveContext` and take `fetch`, `connect` and the keychain from the injected `HactlContext`, which tests fake. See `proposal.md` for why, and the `services`, `resources` and `connections` delta specs for the required behavior.

## Goals / Non-Goals

**Goals:**
- `call` and `get services` reuse the existing transports and error mapping.
- Parsing the service id and building the request body are pure functions, testable without HA.

**Non-Goals:**
- Services that return response data; the output stays a plain array like `get`.
- Validating `--data` against the service's fields; HA does that.

## Decisions

### `call` over REST, `get services` over WebSocket

A service call is `POST /api/services/<domain>/<service>`, whose reply is the list of states that changed. That is exactly the output wanted, and the WebSocket `call_service` command does not return it. `get services` is the WebSocket command `get_services`, read with `readHa` like the other `get` commands.

- Alternative considered: `call_service` over WebSocket. One transport, but no changed states, so a second `get_states` round trip would be needed to reproduce what REST returns.

### `postJson` next to `getJson`

`src/ha.ts` splits the request core out of `getJson` (URL, bearer header, `redirect: 'error'`, 10-second timeout, `unreachable` and `unauthorized` mapping) and builds `getJson` and `postJson(path, body)` on it. `callService(fetch, context, token, domain, service, body)` returns the changed states parsed with an arktype schema of `{ entity_id, state }` (other fields ignored).

### Request body

`buildServiceData(flags)` starts from the parsed `--data` object and sets `entity_id`, `area_id` and `device_id` to the flag's array when that flag was given, so a flag replaces the same key from `--data`. Flags are `kind: 'parsed'` with `variadic: true`. `--data` is parsed with `JSON.parse` and must be a plain object, else `usage_error`.

### Telling a rejected call from an unknown service

HA answers an unknown service and an invalid field with a non-2xx and a message. On HTTP 400 or 404 the command reads `get_services` and answers `not_found` when `<domain>.<service>` is absent, otherwise `ha_error` carrying HA's message from the response body. The lookup runs only on failure, so a successful call stays one request. Any other non-2xx follows the existing `ha_error` rule.

### Services shape

`toServices(services)` flattens `{ domain: { service: { name, description, fields, target } } }` into `{ id: 'domain.service', name, description, target?, fields }`, `fields` an array sorted by `id` with `{ id, name, description, required, example, selector }`. The list command picks `id`, `name` and `description`. `target: true` is set when HA reports a `target` for the service. `selector` is HA's object, passed through unchanged. `--domain` filters on the `id` prefix, as `get entities --domain` does.

## Risks / Trade-offs

- [HA answers an unknown service differently than assumed (status or body)] → verify against `mogersdorf` while implementing, and adjust the failure branch; the specs only fix the outcome.
- [Entity ids that do not exist are silently ignored by HA] → documented in the spec; `[]` is printed.
- [Services that require a response are unusable] → fail with `ha_error` carrying HA's message; response support is a later change that can reshape the output.
