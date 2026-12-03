# Tasks

## 1. Redaction

- [ ] 1.1 Rebuild `src/redact.ts` as `redactData` with the credential names, URL rules, plurals, shape rules, the context token and secret states; verify every scenario of those requirements in `tests/redact.test.ts`
- [ ] 1.2 Add `redactText` and the stateful line redactor; verify the named-value scenarios and a private key split across calls, including a tail starting inside one
- [ ] 1.3 Apply `redactData` to all `get` and `call` output and `redactText` to error messages and hints carrying instance or host text; verify with fixtures holding a secret in a name, label, state, response, HA error and SSH stderr, and that ids and `ctx` output are unchanged
- [ ] 1.4 Reject a context `url` with credentials in `ctx set` and when loading; verify both scenarios and that no message holds the password
- [ ] 1.5 Update the `--help` of `get` and `call` to describe redaction and its limit; verify in `tests/help.test.ts`

## 2. Core log

- [ ] 2.1 Support command subscriptions and a keep-alive ping in `src/ws.ts`, extending `FakeHa`; verify event delivery, a refused non-admin command, a normal close as `unreachable`, and a missing pong
- [ ] 2.2 Add `hactl logs` with `--lines`, `--integration` and `--follow` (no alias) for the Core log, records split into lines, color codes removed and lines redacted; verify the Core, plain line, admin, limit, integration and follow scenarios, and a closed pipe
- [ ] 2.3 Write its `--help`, add it to the app help and README, say in the app help that `logs` prints plain text and that a lost `--follow` fails after printing, and update the `not_found` meaning; verify the help and README tests

## 3. Supervisor and app logs

- [ ] 3.1 Add a streaming HTTP read with no body timeout that sends the token only as a header and follows no redirect; verify against a local test server, including a split line and a 401
- [ ] 3.2 Add the `supervisor` and app sources with the Supervisor and slug checks, `?lines=`, color removal and the non-admin 401; verify every "Other log sources" scenario, `--lines`, `--follow` and the `--integration` conflict

## 4. Integration

- [ ] 4.1 Verify `npm run check` passes
- [ ] 4.2 Against a local container instance, run `logs`, `--lines`, `--integration` and `--follow`, write test secrets with `system_log.write` and confirm none appear, and restart while following
- [ ] 4.3 Confirm on that instance that `logs supervisor` fails saying it needs Supervisor
- [ ] 4.4 With the user's agreement, on a Supervisor install run read-only `logs`, `logs supervisor` and one app log with `--lines` and `--follow`, confirming the line limit including `--lines 1`, that no color codes are printed, how an app that is not installed fails, and that a quiet follow outlives 5 minutes

## Workflow follow-up

- Archive the change after review.
