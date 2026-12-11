# Proposal

## Why

`hactl sync pull` writes YAML 1.2, so strings such as `0:00:00`, `yes`, `on` or `2024-01-01` come out as plain scalars. YAML 1.1 parsers (PyYAML, Ruby Psych, editor plugins, Home Assistant's own loader) read those as numbers, booleans or dates, so a pulled file means something else to every other tool that reads it.

## What Changes

- `sync pull` quotes every string scalar, value or key, that a YAML 1.1 or YAML 1.2 parser would read as anything other than that string. Other scalars and the file's structure are written as before.
- `hactl sync pull --help` states the rule.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `git-sync`: a new requirement that pulled YAML reads the same under YAML 1.1 and 1.2.

## Impact

- Code: the YAML writer in `src/commands/sync.ts`; `tests/git-sync.test.ts`.
- Existing workspace files change only on their next pull, and only where a scalar gains quotes.
