# config Specification

## Purpose

Resolves `hactl`'s settings from the nearest project file and the global settings file, while keeping anything that could redirect a token or run code out of reach of a project folder.

## Requirements

### Requirement: Config folder
The hactl config folder SHALL be `$XDG_CONFIG_HOME/hactl`, or `~/.config/hactl` when that variable is unset or empty. It holds `contexts.json` and `config.json`.

#### Scenario: XDG set
- **GIVEN** `XDG_CONFIG_HOME=/tmp/x`
- **THEN** the config folder is `/tmp/x/hactl`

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

### Requirement: Nearest project file only
The system SHALL stop at the first regular `.hactl.json` file found searching upward from the current folder to the filesystem root, without checking any farther ancestors.

#### Scenario: Parent folder
- **GIVEN** `/proj/.hactl.json` exists
- **WHEN** a command runs in `/proj/a/b`
- **THEN** `/proj/.hactl.json` applies

#### Scenario: No stacking
- **GIVEN** `/proj/.hactl.json` and `/proj/sub/.hactl.json` both exist
- **WHEN** a command runs in `/proj/sub`
- **THEN** only `/proj/sub/.hactl.json` applies

### Requirement: One strict settings schema
`.hactl.json` and `config.json` SHALL share one schema, validated whenever read (including an existing destination of `ctx use --project`; selection reads validate both files when present). Invalid JSON SHALL fail with `config_error` naming the file and parse problem; unknown keys or wrong types SHALL name the file and key. Any other read or lookup I/O error (except a missing file) SHALL fail with `config_error` naming the path.

#### Scenario: Unknown key
- **GIVEN** `/proj/.hactl.json` is `{"context": "home-b", "url": "https://x"}`
- **WHEN** a command reads settings in `/proj`
- **THEN** it fails with `config_error` naming `/proj/.hactl.json` and `url`

#### Scenario: Invalid settings needed for a context mutation
- **GIVEN** settings the command needs to read are invalid
- **WHEN** the user runs `ctx set`, `ctx token-set` or `ctx use`
- **THEN** the command fails with `config_error` without changing contexts, tokens, or settings

### Requirement: Only safe settings are layered
A setting SHALL be in the shared schema only if any folder may set it safely: it MUST NOT affect where a token is sent, how a host is reached, or what is executed. Such values belong in contexts, which no layer overrides.

#### Scenario: Project file cannot redirect a token
- **GIVEN** a folder whose `.hactl.json` selects `home-b`
- **WHEN** a command runs there
- **THEN** the token for `home-b` goes only to the URL in `home-b`'s definition

### Requirement: The context setting
The schema SHALL contain `context`, the name of the active context, set globally with `hactl ctx use` or per folder with a `.hactl.json`. A non-empty `HACTL_CONTEXT` SHALL select the context without reading or validating either file for selection; an empty one SHALL count as unset. Explicit reads for other purposes still follow the strict settings schema. No flag selects a hactl connection profile.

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

### Requirement: Safe file writes
`hactl` SHALL write `contexts.json` and `config.json` atomically, requesting mode 0700 when creating the config folder and 0600 when creating the files. The umask may further restrict these modes, and an existing config folder's permissions are unchanged. It SHALL write `.hactl.json` only for `hactl ctx use --project`, atomically and with the user's default file mode.

#### Scenario: First write
- **GIVEN** the config folder does not exist
- **WHEN** the user runs `hactl ctx set home-b ...`
- **THEN** the folder's permissions are no broader than 0700 and `contexts.json`'s are no broader than 0600

### Requirement: State folder
The hactl state folder SHALL be `$XDG_STATE_HOME/hactl`, or `~/.local/state/hactl` when `XDG_STATE_HOME` is unset or empty. It holds `backups/` for `hactl apply` / `hactl rollback`, and any other subfolder a capability defines for its private recovery data. Folders SHALL be created with mode `0700`, and files SHALL be written atomically with mode `0600`.

#### Scenario: XDG state set
- **GIVEN** `XDG_STATE_HOME=/tmp/s`
- **THEN** the state folder is `/tmp/s/hactl`

#### Scenario: Empty XDG state treated as unset
- **GIVEN** `XDG_STATE_HOME=""`
- **THEN** the state folder is `~/.local/state/hactl`
