# Tasks

## 1. HTTP

- [ ] 1.1 Let `getJson` in `src/ha.ts` take a method and a timeout, keeping the bearer header, `redirect: 'error'`, the error mapping and naming the timeout in the message; verify in `tests/ha.test.ts` that a POST carries the token, refuses a redirect and reports its own timeout, and that the existing `/api/config` tests still pass

## 2. Command

- [ ] 2.1 Add `config_invalid` to `src/errors.ts` with its meaning, and widen the `timeout` meaning to a configuration check; verify the root help test that lists every error code
- [ ] 2.2 Add `hactl check` in `src/commands/check.ts`: `GET /api/config`, the `config` component check, `POST /api/config/core/check_config` with a 60-second timeout, `{ valid, warnings }` output, `config_invalid` with the redacted errors, `ha_error` for a 401, and redaction of warnings; verify every `config-checks` scenario except help, plus the "Configuration error" redaction scenario, in a new `tests/check.test.ts`, including that a token rejected by `/api/config` is still `unauthorized` and that no check is requested without `config`
- [ ] 2.3 Write its `--help` with the apply examples (`hactl call homeassistant.reload_all --wait 0`, `hactl call automation.reload`, `hactl call homeassistant.restart`); register it in `src/app.ts`, name it among the commands that only read in the root help, and add it to the README; verify with a help test for the parts the "Check help" scenario names, an updated read-only test in `tests/help.test.ts`, and the README test

## 3. Integration

- [ ] 3.1 Verify `npm run check` passes
- [ ] 3.2 Against a local container instance with an admin token, verify a valid configuration, one with a deprecated option (warnings), one with an unknown option (`config_invalid`), a `!secret` password quoted in an error (`REDACTED`), and that `hactl check && hactl call homeassistant.reload_all --wait 0` calls nothing when invalid
- [ ] 3.3 Verify that a non-admin token fails with `ha_error` saying an admin token is needed
- [ ] 3.4 Run the `--help` examples against that instance and verify each succeeds

## Workflow follow-up

- Merge the "Rejected token" edit with `add-env-token`'s edit of the same `connections` requirement, whichever change is archived second.
- Archive the change after review.
