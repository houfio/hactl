# Tasks

## 1. `get integrations` and `get repairs`

- [ ] 1.1 Add ArkType schemas and mappers (`toIntegrations`, `toRepairs`) in `src/resources.ts`
- [ ] 1.2 Implement `src/commands/get/integrations.ts` (`--domain`, `--status`, `--limit`, `--count`) and `src/commands/get/repairs.ts` (`--domain`, `--severity`, `--limit`, `--count`); register in `src/commands/get/index.ts`
- [ ] 1.3 Add unit tests in `tests/diagnostics.test.ts` covering filters, `not_found`, and redaction

## 2. `hactl check`

- [ ] 2.1 Add `postJson` and `checkConfig` to `src/ha.ts` with 30s timeout and redacted error handling
- [ ] 2.2 Implement `src/commands/check.ts` and register in `src/app.ts`; add unit tests for valid config, invalid config (redacted), and timeout

## 3. `hactl diagnose`

- [ ] 3.1 Extract reusable Core log fetch/filter helper from `src/commands/logs.ts`
- [ ] 3.2 Implement `src/commands/diagnose.ts` supporting `<entity-id>`, `--device`, `--integration`, instance-wide mode, `--limit`, graceful `logsUnavailable` fallback, and full redaction; register in `src/app.ts`
- [ ] 3.3 Add unit tests for entity, device, integration, instance-wide, non-admin fallback, and conflicting flag errors

## 4. Help and verification

- [ ] 4.1 Update root `--help` and `get --help`; verify in `tests/help.test.ts`
- [ ] 4.2 Run `npm run check` and verify all tests pass

## Workflow follow-up

- Archive the change after review.
