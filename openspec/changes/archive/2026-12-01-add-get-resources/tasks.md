# Tasks

## 1. WebSocket client

- [x] 1.1 Add `NotFoundError` (`not_found`) and document it in the README error table, and verify the error and README tests pass
- [x] 1.2 Add `connect(url)` and a minimal `WebSocketLike` interface to `HactlContext`, wire Node's global `WebSocket` in `buildProcessContext`, and add a scriptable fake HA socket to `tests/helpers.ts`; verify `npm run typecheck` passes
- [x] 1.3 Implement `openHa` (URL from `baseUrl` with `ws`/`wss`, auth handshake, ids, parallel `send`, 10-second timeouts, `close`), and verify with the fake: the URL, that the token appears only in the auth message, and that replies are matched by id
- [x] 1.4 Map failures to `unreachable` (connect error, early close, timeout), `unauthorized` with the `ctx token-set` hint (`auth_invalid`) and `ha_error` (`success: false`, bad message shape), and verify each case

## 2. Resources

- [x] 2.1 Add arktype schemas for states and the entity, device and area registries (only the fields read, unknown fields allowed), and verify them against realistic fixtures in `tests/fixtures/`
- [x] 2.2 Implement `toAreas` and `toDevices`, and verify names, floor, integrations, and left-out empty fields
- [x] 2.3 Implement `toEntities`: union of states and registry, area fallback to the device, name order, `integration`, `hidden`/`disabled`, disabled entries only with `all`; verify the area-from-device, own-area-wins, YAML-only and disabled scenarios

## 3. Commands

- [x] 3.1 Add the `get` route map (help when run alone) and `get areas [id]`, and verify the help, list order, single area, `not_found` and no-SSH scenarios
- [x] 3.2 Add `get devices [id] [--area]`, and verify the list, single device and area filter
- [x] 3.3 Add `get entities [id] [--domain] [--area] [--device] [--all]` with summary fields for lists and full detail for one id, and verify the filters, combined filters, `--all`, single disabled entity, and `token_missing` before any connection

## 4. Docs and integration

- [x] 4.1 Add a `hactl get` section to `README.md` with the three commands, filters and an example, extend the README test to check every `get` subcommand is documented, and verify `npm run check` passes

## Workflow follow-up

- Run `hactl get areas`, `get devices` and `get entities --area <area>` against `mogersdorf` before archiving.
- Archive the change after review.
