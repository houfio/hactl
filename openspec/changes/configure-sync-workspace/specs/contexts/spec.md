# Spec Delta

## MODIFIED Requirements

### Requirement: Settings files
Both settings files SHALL accept an optional nonempty `context` name. Only `.hactl.json` SHALL also accept an optional `workspace` string as defined by sync. Validate whenever read; a missing file counts as empty. Invalid JSON, unknown keys or wrong types SHALL fail with `config_error` naming the file and problem, and other read errors with `config_error` naming the path. Neither file can change where a token is sent, how a host is reached or what runs.

#### Scenario: Unknown key
- **GIVEN** `/proj/.hactl.json` is `{"context": "home-b", "url": "https://x"}`
- **WHEN** a command reads settings in `/proj`
- **THEN** it fails with `config_error` naming `/proj/.hactl.json` and `url`

#### Scenario: Project file cannot redirect a token
- **GIVEN** a folder whose `.hactl.json` selects `home-b`
- **WHEN** a command runs there
- **THEN** the token for `home-b` goes only to the URL in `home-b`'s definition

#### Scenario: Invalid settings during a context change
- **GIVEN** a settings file the command reads is invalid
- **WHEN** running `ctx set`, `ctx token-set` or `ctx use`
- **THEN** it fails with `config_error` without changing contexts, tokens or settings

#### Scenario: Workspace without a context
- **GIVEN** the nearest `.hactl.json` is `{"workspace":"ha"}`, a parent selects `home-b`, the global selection is `home-a` and there is no environment override
- **WHEN** resolving the active context
- **THEN** it is `home-a` even if `ha` does not yet exist

#### Scenario: No global workspace
- **WHEN** reading global `config.json` containing `workspace`
- **THEN** fail with `config_error` naming the file and key

### Requirement: Select a context
`hactl ctx use <name>` SHALL set `context` in global `config.json` or, with `--project`, in the current folder's `.hactl.json`, preserving its `workspace`, and print the entry. When `HACTL_CONTEXT` or, for a global choice, a `.hactl.json` overrides it here, it SHALL still succeed, print the entry without `active` and warn naming the override. An unknown name SHALL fail with `context_not_found` and write nothing. There is no `hactl ctx <name>` shortcut.

#### Scenario: Overridden by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** running `hactl ctx use home-a` in `/proj`
- **THEN** the global `context` is `home-a`, the printed entry has no `active`, and a warning names `/proj/.hactl.json`

#### Scenario: Select for a folder
- **GIVEN** no project file in `/proj`
- **WHEN** running `hactl ctx use home-b --project` in `/proj`
- **THEN** `/proj/.hactl.json` is `{ "context": "home-b" }` and `config.json` is unchanged

#### Scenario: Preserve a project workspace
- **GIVEN** `/proj/.hactl.json` contains `{"workspace":"./ha"}`
- **WHEN** running `hactl ctx use home-b --project` in `/proj`
- **THEN** it contains both `context: home-b` and the original `workspace: ./ha`, without creating a workspace or editing any parent file
