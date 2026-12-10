# Tasks

## 1. Remove commands

- [ ] 1.1 Delete `hactl diagnose` (command, help, tests); verify `hactl diagnose` is an unknown command (exit 251)
- [ ] 1.2 Delete `hactl snapshot` and `hactl diff` with `src/snapshot.ts` and their tests; verify both are unknown commands and no other module imports the snapshot code
- [ ] 1.3 Delete `hactl get blueprints` and `hactl get exposed-entities` with their tests; verify `hactl get --help` no longer lists them
- [ ] 1.4 Remove `overview`'s `unavailableEntities`, `recentErrors` and `--limit`, and verify the overview tests and `hactl overview --help`
- [ ] 1.5 Remove `search --all` and verify `hactl search x --all` fails with `usage_error` in tests

## 2. Contexts and help

- [ ] 2.1 Align settings loading and `ctx --help` with "Context selection" and "Settings files" wording without changing behavior; verify `tests/settings.test.ts` and `tests/contexts.test.ts` pass unchanged apart from renamed cases
- [ ] 2.2 Update root help (classification, exit statuses, `diagnose`/`snapshot`/`diff` references in other commands' help such as `overview` and `check`) and README; verify `grep -rn 'diagnose\|snapshot\|exposed-entities\|blueprints' src README.md` finds nothing outdated and `npm run check` passes

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
- After archiving, update the Purpose of `openspec/specs/resources/spec.md` (no exposed entities or blueprints) and `openspec/specs/diagnostics/spec.md` (no diagnostic bundles).
