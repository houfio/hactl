# Tasks

## 1. Quote ambiguous scalars

- [ ] 1.1 Serialize pulled items through a `yaml` Document whose string scalars are double-quoted when YAML 1.1 or 1.2 would resolve them to something else; verify with one test per scenario of "Pulled YAML is unambiguous" in `tests/git-sync.test.ts`, each also parsing the written file with `version: '1.1'` and comparing to the live form
- [ ] 1.2 State the quoting rule in `hactl sync pull --help`; verify the help test and `npm run check` pass
- [ ] 1.3 Pull an automation with a time offset from a local test instance into a scratch workspace and verify the file quotes it

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
