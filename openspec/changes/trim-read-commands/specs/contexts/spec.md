## ADDED Requirements

### Requirement: Context selection
The active context SHALL be a non-empty `HACTL_CONTEXT`, else `context` in the nearest `.hactl.json` found searching upward from the current folder (only the nearest file applies), else `context` in the global `config.json`. An empty `HACTL_CONTEXT` counts as unset and, when set, neither file is read for selection. No flag selects a context.

#### Scenario: Environment wins
- **GIVEN** `config.json` selects `home-a`, `.hactl.json` selects `home-b`, and `HACTL_CONTEXT=home-c`
- **THEN** `home-c` is used

#### Scenario: Project file over global
- **GIVEN** `config.json` selects `home-a` and `/proj/.hactl.json` selects `home-b`
- **WHEN** a command runs in `/proj/a/b`
- **THEN** `home-b` is used

#### Scenario: No stacking
- **GIVEN** `/proj/.hactl.json` and `/proj/sub/.hactl.json` both exist
- **WHEN** a command runs in `/proj/sub`
- **THEN** only `/proj/sub/.hactl.json` applies

#### Scenario: Empty variable
- **GIVEN** `config.json` selects `home-a` and `HACTL_CONTEXT` is empty
- **THEN** `home-a` is used

#### Scenario: Unknown context from the environment
- **GIVEN** `HACTL_CONTEXT=nope`
- **WHEN** a command that talks to HA runs
- **THEN** it fails with `context_not_found`, naming `HACTL_CONTEXT`, and makes no network call

#### Scenario: No flag
- **WHEN** the user runs `hactl ctx list --context home-b`
- **THEN** it fails with `usage_error`

### Requirement: Settings files
`.hactl.json` and the global `config.json` SHALL hold only `{ "context": <name> }` and be validated whenever read; a missing file counts as empty. Invalid JSON, unknown keys or wrong types SHALL fail with `config_error` naming the file and the problem, and other read errors with `config_error` naming the path. Neither file can change where a token is sent, how a host is reached or what runs.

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
- **WHEN** the user runs `ctx set`, `ctx token-set` or `ctx use`
- **THEN** it fails with `config_error` without changing contexts, tokens or settings

### Requirement: Config folder and files
The config folder SHALL be `$XDG_CONFIG_HOME/hactl`, or `~/.config/hactl` when that is unset or empty, holding `contexts.json` and `config.json`. Contexts SHALL come only from `contexts.json`: a missing file means none, an invalid one fails with `config_error` naming the file and problem and is never rewritten. Both files SHALL be written atomically, requesting mode 0700 for a new folder and 0600 for new files. `.hactl.json` is written only by `ctx use --project`.

#### Scenario: XDG set
- **GIVEN** `XDG_CONFIG_HOME=/tmp/x`
- **THEN** the config folder is `/tmp/x/hactl`

#### Scenario: Invalid file
- **GIVEN** a context in `contexts.json` has an unknown field
- **WHEN** any command reads it
- **THEN** it fails with `config_error` naming the file and the field, and the file is unchanged

### Requirement: List and delete contexts
`hactl ctx list` SHALL print every context's entry as a JSON array in the order of `contexts.json`. `hactl ctx delete <name>` SHALL remove the context and its keychain token, clear the global selection if it named it, and print the entry as it was. An unknown name SHALL fail with `context_not_found` listing the defined names.

#### Scenario: Delete the selected context
- **GIVEN** `home-a` is selected globally and has a token
- **WHEN** the user runs `hactl ctx delete home-a`
- **THEN** the context, its token and the global selection are gone, and the printed entry has `token` `set`

### Requirement: Select a context
`hactl ctx use <name>` SHALL set `context` in the global `config.json`, and with `--project` in `.hactl.json` in the current folder instead, and print the entry. When `HACTL_CONTEXT` or, for a global choice, a `.hactl.json` overrides it here, it SHALL still succeed, print the entry without `active` and warn naming the override. An unknown name SHALL fail with `context_not_found` and write nothing. There is no `hactl ctx <name>` shortcut.

#### Scenario: Overridden by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** the user runs `hactl ctx use home-a` in `/proj`
- **THEN** the global `context` is `home-a`, the printed entry has no `active`, and a warning names `/proj/.hactl.json`

#### Scenario: Select for a folder
- **WHEN** the user runs `hactl ctx use home-b --project` in `/proj`
- **THEN** `/proj/.hactl.json` is `{ "context": "home-b" }` and `config.json` is unchanged

### Requirement: Verify checks
Verify SHALL request `/api/config`, failing with `install_mismatch` when HA's `hassio` component contradicts the context's install type, then authenticate a WebSocket. With `ssh`, it SHALL then log in (`ssh_failed`), check a `docker` container runs (`container_not_running`) and read `/config/.HA_VERSION` on the host or in the container (`config_dir_missing`). It SHALL print `{ http, websocket }` booleans, adding `ssh` when configured.

#### Scenario: All checks pass
- **GIVEN** a working `haos` context with `ssh` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it prints `{ "http": true, "websocket": true, "ssh": true }`

#### Scenario: docker context on a HAOS host
- **GIVEN** the active context has `install` `docker` and HA reports the `hassio` component
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `install_mismatch`, hinting `hactl ctx set <name> --install haos`

### Requirement: Context entries
A context entry SHALL be `{ name, url, install, ssh, token, active }` with `url` without a trailing slash and absent values left out. `token` SHALL be `env` when `HACTL_TOKEN` applies, else `set`, `missing`, or `unknown` without a keychain, and determining it never fails. `active` SHALL appear only on the active context, holding its `source` (`env`, `project` or `global`) and, for files, the `path`.

#### Scenario: Selected by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** the user runs `hactl ctx list` in `/proj/sub`
- **THEN** `home-b` has `active` `{ "source": "project", "path": "/proj/.hactl.json" }` and no other entry has `active`

#### Scenario: No keychain
- **GIVEN** a machine without a keychain tool and no `HACTL_TOKEN`
- **WHEN** the user runs `hactl ctx list`
- **THEN** it succeeds and every entry has `token` `unknown`

## MODIFIED Requirements

### Requirement: Commands resolve the active context
Commands that talk to HA SHALL use the active context and its token: `HACTL_TOKEN` when it applies, otherwise the keychain's. Selection follows "Context selection". No selection fails with `no_context`; an undefined name fails with `context_not_found` naming the file or `HACTL_CONTEXT`; no token fails with `token_missing`, hinting `hactl ctx token-set <name>` and `HACTL_TOKEN`. These failures SHALL occur before any network or SSH call.

#### Scenario: No context selected
- **GIVEN** neither the environment, the nearest project file nor global settings selects a context
- **WHEN** a command that talks to HA runs
- **THEN** it fails with `no_context` and makes no network or SSH call

#### Scenario: Unknown context from a project file
- **GIVEN** `/proj/.hactl.json` selects `nope`
- **WHEN** a command that talks to HA runs in `/proj`
- **THEN** it fails with `context_not_found`, naming `/proj/.hactl.json`

#### Scenario: Missing token
- **GIVEN** `home-b` is active, has no stored token, and `HACTL_TOKEN` does not apply to it
- **WHEN** a command that talks to HA runs
- **THEN** it fails with `token_missing`, naming `hactl ctx token-set home-b` and `HACTL_TOKEN`

## REMOVED Requirements

### Requirement: Settings layers
**Reason**: Replaced by "Context selection"; `context` is the only setting.
**Migration**: None; behavior is unchanged.

### Requirement: The context setting
**Reason**: Replaced by "Context selection".
**Migration**: None; behavior is unchanged.

### Requirement: One strict settings schema
**Reason**: Replaced by "Settings files".
**Migration**: None; behavior is unchanged.

### Requirement: Only safe settings are layered
**Reason**: Replaced by "Settings files".
**Migration**: None; behavior is unchanged.

### Requirement: Config folder
**Reason**: Merged into "Config folder and files".
**Migration**: None.

### Requirement: Contexts are defined only in contexts.json
**Reason**: Merged into "Config folder and files".
**Migration**: None.

### Requirement: Safe file writes
**Reason**: Merged into "Config folder and files".
**Migration**: None.

### Requirement: List contexts
**Reason**: Merged into "List and delete contexts".
**Migration**: None.

### Requirement: Delete a context
**Reason**: Merged into "List and delete contexts".
**Migration**: None.

### Requirement: Switch the global context
**Reason**: Merged into "Select a context".
**Migration**: None.

### Requirement: Select a context for a folder
**Reason**: Merged into "Select a context".
**Migration**: None.

### Requirement: Verify the HTTP side
**Reason**: Merged into "Verify checks".
**Migration**: None.

### Requirement: Verify the WebSocket side
**Reason**: Merged into "Verify checks".
**Migration**: None.

### Requirement: Verify the SSH side
**Reason**: Merged into "Verify checks".
**Migration**: None.

### Requirement: Verify output
**Reason**: Merged into "Verify checks".
**Migration**: None.

### Requirement: Context entry
**Reason**: Merged into "Context entries".
**Migration**: None.

### Requirement: Token state in the entry
**Reason**: Merged into "Context entries".
**Migration**: None.

### Requirement: Active state in the entry
**Reason**: Merged into "Context entries".
**Migration**: None.
