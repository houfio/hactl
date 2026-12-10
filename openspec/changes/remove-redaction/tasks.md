# Tasks

## 1. Token scrub

- [ ] 1.1 Replace `src/redact.ts` with a scrub of the active context's literal token, applied on the shared JSON, text-line, error and file-write paths; verify with a unit test that a token inside a value, a log line and an error message prints as `REDACTED` and that a webhook ID prints unchanged
- [ ] 1.2 Remove every other import of the old redaction helpers across `src/` and verify `npm run typecheck` passes

## 2. Remove redaction-only paths

- [ ] 2.1 Remove the secret-value state prefetch from `template`, `traces`, `logbook`, `history` and `watch`, and verify their tests no longer expect a states read before the main request
- [ ] 2.2 Remove `REDACTED` placeholder refusals from `apply` input and sync desired bodies, and export refusals from `sync adopt`/`pull` and `components pull`; verify an automation with a `webhook_id` trigger can be applied and adopted in tests
- [ ] 2.3 Remove the active-token refusal for backups and sync preimages and verify the related tests are gone or updated
- [ ] 2.4 Make `watch --until` and `get entities --state` compare HA's actual state and verify with tests on a password-mode `input_text`

## 3. Help, docs and specs

- [ ] 3.1 Update root help and every command help that mentions redaction or `REDACTED` (including the `--help` of `logs`, `traces`, `template`, `snapshot`, `apply`, `sync`, `integration`), and README; verify `grep -ri redact src README.md` only finds the token scrub
- [ ] 3.2 Delete `tests/redact.test.ts` cases for removed rules and update command tests; verify `npm run check` passes
- [ ] 3.3 Verify against the dev instance (`npm run dev:up`) that `hactl get entities` prints real camera `access_token` attributes and that `hactl logs` scrubs the active token

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
- After archiving, remove "redacted" from the Purpose of `openspec/specs/watch/spec.md` and `openspec/specs/history/spec.md`.
