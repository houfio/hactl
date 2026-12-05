# Spec Delta

## MODIFIED Requirements

### Requirement: Settings layers
Each setting SHALL take its value from the nearest project file only, then from the global `config.json` if that project file is absent or omits it, then from the built-in default. No flag sets a setting, and no environment variable does, except that `HACTL_CONTEXT` selects the context (see "The context setting"). A missing `config.json` counts as empty.

#### Scenario: Environment selects the context
- **GIVEN** `config.json` selects `home-a`, `.hactl.json` selects `home-b`, and `HACTL_CONTEXT=home-c`
- **THEN** `home-c` is used

#### Scenario: Environment ignored
- **GIVEN** `config.json` selects `home-a`, `HACTL_TOKEN` is set and `HACTL_CONTEXT` is not
- **THEN** `home-a` is the selected context

#### Scenario: Project file over global
- **GIVEN** `config.json` selects `home-a` and `.hactl.json` selects `home-b`
- **THEN** `home-b` is used

### Requirement: The context setting
The schema SHALL contain `context`, the name of the active context. It is set globally with `hactl ctx use`, or per folder with a `.hactl.json`, written by hand or with `hactl ctx use --project`. A non-empty `HACTL_CONTEXT` SHALL select the context without reading or validating either file for selection. Explicit reads for other purposes still follow the strict settings schema, including validation of an existing `ctx use --project` destination. An empty `HACTL_CONTEXT` SHALL count as unset. No flag selects a hactl connection profile.

#### Scenario: No flag
- **WHEN** the user runs `hactl ctx list --context home-b`
- **THEN** it fails with `usage_error`

#### Scenario: Empty variable
- **GIVEN** `config.json` selects `home-a` and `HACTL_CONTEXT` is empty
- **THEN** `home-a` is used

#### Scenario: Unknown context from the environment
- **GIVEN** `HACTL_CONTEXT=nope`
- **WHEN** a command that talks to HA runs
- **THEN** it fails with `context_not_found`, naming `HACTL_CONTEXT`, and makes no network call
