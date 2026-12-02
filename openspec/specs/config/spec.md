# config Specification

## Purpose

Resolves `hactl`'s settings from the nearest project file and the global settings file, while keeping anything that could redirect a token or run code out of reach of a project folder.

## Requirements

### Requirement: Config folder
The hactl config folder SHALL be `$XDG_CONFIG_HOME/hactl`, or `~/.config/hactl` when that variable is unset. It holds `contexts.json` and `config.json`.

#### Scenario: XDG set
- **GIVEN** `XDG_CONFIG_HOME=/tmp/x`
- **THEN** the config folder is `/tmp/x/hactl`

### Requirement: Settings layers
Each setting SHALL take its value from the nearest `.hactl.json` that sets it, then the global `config.json`, then the built-in default. No flag or environment variable sets a setting. A missing `config.json` counts as empty.

#### Scenario: Environment ignored
- **GIVEN** `config.json` selects `home-a` and `HACTL_CONTEXT=home-c`
- **THEN** `home-a` is used

#### Scenario: Project file over global
- **GIVEN** `config.json` selects `home-a` and `.hactl.json` selects `home-b`
- **THEN** `home-b` is used

### Requirement: Nearest project file only
The system SHALL use the first `.hactl.json` found searching upward from the current folder to the filesystem root, and ignore any further up.

#### Scenario: Parent folder
- **GIVEN** `/proj/.hactl.json` exists
- **WHEN** a command runs in `/proj/a/b`
- **THEN** `/proj/.hactl.json` applies

#### Scenario: No stacking
- **GIVEN** `/proj/.hactl.json` and `/proj/sub/.hactl.json` both exist
- **WHEN** a command runs in `/proj/sub`
- **THEN** only `/proj/sub/.hactl.json` applies

### Requirement: One strict settings schema
`.hactl.json` and `config.json` SHALL share one schema. Invalid JSON, an unknown key or a wrong type fails with `config_error` naming the file and key.

#### Scenario: Unknown key
- **GIVEN** `/proj/.hactl.json` is `{"context": "home-b", "url": "https://x"}`
- **WHEN** any command runs in `/proj`
- **THEN** it fails with `config_error` naming `/proj/.hactl.json` and `url`

### Requirement: Only safe settings are layered
A setting SHALL be in the shared schema only if any folder may set it safely: it MUST NOT affect where a token is sent, how a host is reached, or what is executed. Such values belong in contexts, which no layer overrides.

#### Scenario: Project file cannot redirect a token
- **GIVEN** a folder whose `.hactl.json` selects `home-b`
- **WHEN** a command runs there
- **THEN** the token for `home-b` goes only to the URL in `home-b`'s definition

### Requirement: The context setting
The schema SHALL contain `context`, the name of the active context. It is set globally with `hactl ctx use`, or per folder with a `.hactl.json`, written by hand or with `hactl ctx use --project`; no command takes a `--context` flag.

#### Scenario: No flag
- **WHEN** the user runs `hactl ctx list --context home-b`
- **THEN** it fails with `usage_error`

### Requirement: Safe file writes
`hactl` SHALL write `contexts.json` and `config.json` atomically, creating the config folder with mode 0700 and the files with mode 0600. It SHALL write `.hactl.json` only for `hactl ctx use --project`, atomically and with the user's default file mode.

#### Scenario: First write
- **GIVEN** the config folder does not exist
- **WHEN** the user runs `hactl ctx set home-b ...`
- **THEN** the folder has mode 0700 and `contexts.json` has mode 0600
