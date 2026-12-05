# Tasks

## 1. HTTP and error groundwork

- [ ] 1.1 Let `getJson` in `src/ha.ts` take a method and a timeout, keeping the bearer header, `redirect: 'error'`, the error mapping and naming the timeout in the message; verify in `tests/ha.test.ts` that a POST carries the token, refuses a redirect and reports its own timeout, and that existing `/api/config` tests still pass
- [ ] 1.2 Add `config_invalid` to `src/errors.ts` with its meaning, and widen the `timeout` meaning to a configuration check; verify the root help test that lists every error code

## 2. `get integrations` and `get repairs`

- [ ] 2.1 Add ArkType schemas and mappers (`toIntegrations`, `toRepairs`) in `src/resources.ts`
- [ ] 2.2 Implement `src/commands/get/integrations.ts` (`--domain`, `--status`, `--limit`, `--count`) and `src/commands/get/repairs.ts` (`--domain`, `--severity`, `--limit`, `--count`); register in `src/commands/get/index.ts`
- [ ] 2.3 Add unit tests in `tests/diagnostics.test.ts` covering filters, `not_found`, and redaction

## 3. `hactl check`

- [ ] 3.1 Implement `src/commands/check.ts`: `GET /api/config`, the `config` component check, `POST /api/config/core/check_config` with a 60-second timeout, `{ valid, warnings }` output, `config_invalid` with redacted errors, `ha_error` for a 401, and redaction of warnings; register in `src/app.ts`
- [ ] 3.2 Add unit tests in `tests/check.test.ts` covering valid, valid with warnings, invalid (`config_invalid`), chained failure (empty stdout), non-admin 401 (`ha_error`), rejected token on `/api/config` (`unauthorized`), missing `config` integration (no check sent), 60-second timeout, and redacted error/warning text

## 4. `hactl diagnose`

- [ ] 4.1 Extract reusable Core log fetch/filter helper from `src/commands/logs.ts`
- [ ] 4.2 Implement `src/commands/diagnose.ts` supporting `<entity-id>`, `--device`, `--integration`, instance-wide mode, `--limit`, graceful `logsUnavailable` fallback, and full redaction; register in `src/app.ts`
- [ ] 4.3 Add unit tests for entity, device, integration, instance-wide, non-admin fallback, and conflicting flag errors

## 5. Help, README and verification

- [ ] 5.1 Write `--help` for `get integrations`, `get repairs`, `check` (including `homeassistant.reload_all --wait 0`, `automation.reload`, `homeassistant.restart`) and `diagnose`; update root `--help`, `get --help`, and README; verify in `tests/help.test.ts` and the README test
- [ ] 5.2 Run `npm run check` and verify all tests pass
- [ ] 5.3 Against a local container instance, verify `check` (valid, warnings, invalid, redacted `!secret`, non-admin, chained `&&`), `get integrations`, `get repairs`, and `diagnose`

## Workflow follow-up

- Merge the "Rejected token" edit with `add-env-token`'s edit of the same `connections` requirement, whichever change is archived second.
- Archive the change after review.
