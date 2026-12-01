# Tasks

## 1. HTTP POST

- [ ] 1.1 Split the shared request core out of `getJson` in `src/ha.ts` and add `postJson`; verify with the fake fetch that the body, the bearer header and `redirect: 'error'` are sent, and that timeout and 401 map to `unreachable` and `unauthorized`
- [ ] 1.2 Add `callService` returning the changed states parsed with an arktype schema; verify a success, an empty array and a malformed reply (`ha_error`)

## 2. Services

- [ ] 2.1 Add the services schema and `toServices` to `src/resources.ts`; verify the flattened ids, sorted fields, `target`, and left-out absent fields against a fixture in `tests/fixtures/ha/`
- [ ] 2.2 Add `get services [id] [--domain]` and list `services` in the `get` help; verify the list, `--domain`, a single service with fields, `not_found`, and no SSH use

## 3. Call

- [ ] 3.1 Add the service id parser and `buildServiceData` (repeatable `--entity`, `--area`, `--device`, `--data`); verify the malformed id, non-object data, and flag-over-data scenarios
- [ ] 3.2 Add the `hactl call` command to `src/app.ts`: print `[{ id, state }]` sorted by `id`; on HTTP 400 or 404 look up `get_services` to answer `not_found` or `ha_error` with HA's message; verify success, `[]`, unknown service, invalid field, and `token_missing` before any request

## 4. Docs and integration

- [ ] 4.1 Add a `hactl call` and `get services` section to `README.md`, extend the README test to cover the new commands, and verify `npm run check` passes

## Workflow follow-up

- Run `hactl get services --domain light`, `get services light.turn_on` and a `hactl call` on a harmless entity against `mogersdorf`, including an unknown service and an invalid field, before archiving.
- Archive the change after review.
