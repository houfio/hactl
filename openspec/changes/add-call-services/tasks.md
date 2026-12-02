# Tasks

## 1. WebSocket

- [x] 1.1 Let `HaSession.send` carry parameters and add `subscribe` in `src/ws.ts`, extending `FakeHa` with events; verify the sent messages, event delivery, a dropped connection (`unreachable`), and a rejected command's error code and translation key
- [x] 1.2 Remove `postJson`, `callService` and `HaHttpError` and restore `getJson` in `src/ha.ts`; verify `verify`'s tests pass unchanged

## 2. Services

- [x] 2.1 Add the services schema and `toServices` to `src/resources.ts`; verify the flattened ids, sorted fields, fields lifted out of sections, `target`, `response` as optional or required, and left-out absent fields against a fixture in `tests/fixtures/ha/`
- [x] 2.2 Add `get services [id] [--domain]` and list `services` in the `get` help; verify the list, `--domain`, a single service with fields, `not_found`, and no SSH use

## 3. Call

- [x] 3.1 Add the service id parser and `buildServiceData` (repeatable `--entity`, `--area`, `--device`, `--data`); verify the malformed id, non-object data, and flag-over-data scenarios
- [x] 3.2 Move `hactl call` to `call_service` over WebSocket: print `[{ id, state }]` sorted by `id`, or the response data with `--response`; map HA's error to `not_found` or `ha_error` with the `--response` or `get services` hint, without further requests; verify success, `[]`, unknown service, invalid field, response data, both hints, and `token_missing` before connecting
- [x] 3.3 Collect changes by context id and targeted entities (expanded with `extract_from_target` and `entity_id` member attributes), and add `--wait`; verify the domain filter, `homeassistant.*`, no expansion without targets or with `--wait 0`, a late change without the context id, a change after the reply, an unrelated change, that changes do not end the wait, nested and cyclic members, `--wait 0`, and `--wait` with `--response`

## 4. Docs and integration

- [x] 4.1 Update the `hactl call` section of `README.md` for waiting, `--wait`, the meaning of `[]`, and that past 5 seconds only targeted entities, group and scene members and freshly commanded devices are reliably reported, add `--wait` to the README test, and verify `npm run check` passes

## Workflow follow-up

- Run `hactl get services --domain light`, `get services light.turn_on` and a `hactl call` on a harmless entity against a real instance, including an unknown service, an invalid field, a `--response` call to a read-only service and a response-required one without the flag, before archiving.
- Archive the change after review.
