# contexts Specification

## Purpose

Lets a user or agent define the Home Assistant instances `hactl` can talk to, choose one, and keep each instance's token in the OS keychain where neither files nor command output can expose it.

## Requirements

### Requirement: Contexts are defined only in contexts.json
Contexts SHALL be read only from `contexts.json` in the hactl config folder. Nothing else can define or change a context. A missing file means no contexts; an invalid file fails with `config_error` naming the file and the problem, and is never rewritten.

#### Scenario: Missing file
- **GIVEN** no `contexts.json` exists
- **WHEN** the user runs `hactl ctx list`
- **THEN** it prints an empty list

#### Scenario: Invalid file
- **GIVEN** a context in `contexts.json` has an unknown field
- **WHEN** any command reads it
- **THEN** it fails with `config_error` naming the file and the field, and the file is unchanged

### Requirement: Context fields
A context SHALL have a `name` matching `^[a-z0-9][a-z0-9-]*$`, a `url`, and an `install` of `haos` or `docker`. Both MAY have `ssh`, which has no default: a context without `ssh` has no SSH access. `docker` contexts MAY have `container`; `haos` contexts MUST NOT have `container`. Both MAY have `configDir`.

#### Scenario: haos defaults
- **GIVEN** a `haos` context with url `https://ha.local:8123` and no `ssh` or `configDir`
- **THEN** `configDir` resolves to `/config` and `ssh` stays unset

#### Scenario: docker defaults
- **GIVEN** a `docker` context without `configDir` or `container`
- **THEN** `configDir` resolves to `/opt/homeassistant/config` and `container` to `homeassistant`

#### Scenario: docker without SSH
- **WHEN** the user runs `hactl ctx set home-c --url https://ha.example.ts.net --install docker`
- **THEN** `home-c` is saved without `ssh`

### Requirement: Create or update a context
`hactl ctx set <name>` SHALL create the context (requiring `--url` and `--install`) or update only the given fields of an existing one, validating the result before writing. It SHALL NOT change the selected context.

#### Scenario: Create
- **WHEN** the user runs `hactl ctx set home-b --url https://ha.example.ts.net --install docker --ssh lex@server`
- **THEN** `home-b` is saved with those fields and the selected context is unchanged

#### Scenario: Partial update
- **GIVEN** `home-b` exists
- **WHEN** the user runs `hactl ctx set home-b --ssh lex@other`
- **THEN** only `ssh` changes

#### Scenario: Invalid input
- **WHEN** the name is invalid, `--install` is missing on create, or `--container` is given for `haos`
- **THEN** it fails with `usage_error` naming the problem, and nothing is written

### Requirement: ctx without a subcommand shows help
`hactl ctx` on its own SHALL print the help for the `ctx` commands and change nothing.

#### Scenario: Help
- **WHEN** the user runs `hactl ctx`
- **THEN** it prints the `ctx` help, listing every subcommand, and exits with code 0

### Requirement: List contexts
`hactl ctx list` SHALL print all contexts as JSON, marking the one active in the current folder.

#### Scenario: Active marker
- **GIVEN** contexts `home-a` and `home-b`, with `home-b` active
- **WHEN** the user runs `hactl ctx list`
- **THEN** both are listed and only `home-b` is marked active

### Requirement: Describe a context
`hactl ctx describe <name>` SHALL print the context with defaults resolved, and `token: set` or `token: missing`.

#### Scenario: Describe
- **GIVEN** `home-b` has a stored token
- **WHEN** the user runs `hactl ctx describe home-b`
- **THEN** it prints the resolved fields and `token: set`

#### Scenario: Unknown context
- **WHEN** the user runs `hactl ctx describe nope`
- **THEN** it fails with `context_not_found` and lists the defined names

### Requirement: Switch the global context
`hactl ctx use <name>` SHALL set `context` in the global `config.json`. If a higher layer overrides it in the current folder, it SHALL still succeed and warn on standard error, naming the override. There is no `hactl ctx <name>` shortcut.

#### Scenario: Switch
- **WHEN** the user runs `hactl ctx use home-a`
- **THEN** the global `context` is `home-a`

#### Scenario: Overridden by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** the user runs `hactl ctx use home-a` in `/proj`
- **THEN** the global `context` is `home-a`, and a warning says `home-b` stays active here because of `/proj/.hactl.json`

#### Scenario: Name matches a subcommand
- **GIVEN** a context named `current`
- **WHEN** the user runs `hactl ctx use current`
- **THEN** the global `context` is `current`

#### Scenario: Bare name
- **WHEN** the user runs `hactl ctx home-a`
- **THEN** it fails with `usage_error` and the global `context` is unchanged

### Requirement: Show the active context
`hactl ctx current` SHALL print the active context, its source (`flag`, `env`, `project` or `global`), and for `project` the file path.

#### Scenario: From a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** the user runs `hactl ctx current` in `/proj/sub`
- **THEN** it prints `home-b`, source `project`, path `/proj/.hactl.json`

#### Scenario: Nothing selected
- **WHEN** no layer selects a context
- **THEN** it fails with `no_context`, suggests `hactl ctx use <name>`, and lists the defined names

### Requirement: Delete a context
`hactl ctx delete <name>` SHALL remove the context and its token. If the global `config.json` selects it, that selection SHALL be removed.

#### Scenario: Delete the selected context
- **GIVEN** `home-a` is selected globally and has a token
- **WHEN** the user runs `hactl ctx delete home-a`
- **THEN** the context, its token and the global selection are gone

### Requirement: Store a token
`hactl ctx token-set <name>` SHALL read the token from a hidden prompt on a terminal, otherwise from standard input, and store it in the OS keychain (service `hactl`, account = context name). macOS and Linux only.

#### Scenario: From standard input
- **WHEN** the user runs `printf %s "$T" | hactl ctx token-set home-b`
- **THEN** the token is stored for `home-b`

#### Scenario: Token as a flag
- **WHEN** the user runs `hactl ctx token-set home-b --token abc`
- **THEN** it fails with `usage_error` saying the token is read from standard input

#### Scenario: Empty input
- **WHEN** standard input is empty
- **THEN** it fails with `usage_error` and stores nothing

#### Scenario: No keychain
- **GIVEN** a machine without `security` or `secret-tool`
- **WHEN** the user runs `hactl ctx token-set home-b`
- **THEN** it fails with `keychain_unavailable` naming the missing tool, and writes no file

### Requirement: Tokens stay in the keychain
A token SHALL NOT be written to any file, printed by any command, or passed in any process argument list.

#### Scenario: Not in output
- **GIVEN** `home-b` has a stored token
- **WHEN** the user runs `hactl ctx list`, `hactl ctx describe home-b` or `hactl config view`
- **THEN** the token appears in none of the output

### Requirement: Commands resolve the active context
Commands that talk to HA SHALL use the active context and its token. If the selected context is undefined, they fail with `context_not_found` naming the selection's source. If it has no token, they fail with `token_missing` telling the user to run `hactl ctx token-set <name>`.

#### Scenario: Unknown context from the environment
- **GIVEN** `HACTL_CONTEXT=nope`
- **WHEN** a command that talks to HA runs
- **THEN** it fails with `context_not_found`, naming `HACTL_CONTEXT`

#### Scenario: Missing token
- **GIVEN** `home-b` is active and has no token
- **WHEN** a command that talks to HA runs
- **THEN** it fails with `token_missing`, naming `hactl ctx token-set home-b`

### Requirement: Errors
Every failure SHALL exit non-zero, print nothing on standard output, and print to standard error a stable code (`config_error`, `context_not_found`, `no_context`, `token_missing`, `keychain_unavailable`, `usage_error`, the connection codes, `install_mismatch`, `container_not_running`, `config_dir_missing`) with a next step. Context errors SHALL occur before any network or SSH call.

#### Scenario: Error shape
- **WHEN** any command in this spec fails
- **THEN** standard error starts with the code and includes a next step, and standard output is empty

### Requirement: Verify a context
`hactl ctx verify [name]` SHALL check the named context, or the active one when no name is given, by running the HTTP checks and then the SSH checks in a fixed order. It SHALL stop at the first failing check. Context and token errors SHALL occur before any check. A name together with `--context` SHALL fail with `usage_error`.

#### Scenario: Active context
- **GIVEN** `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it checks `home-b`

#### Scenario: Named context
- **GIVEN** `home-a` is active
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it checks `home-b`, and the selection is unchanged

#### Scenario: Name and flag
- **WHEN** the user runs `hactl ctx verify home-b --context home-a`
- **THEN** it fails with `usage_error` and makes no request

#### Scenario: Missing token
- **GIVEN** `home-b` has no token
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it fails with `token_missing` and makes no request or SSH call

#### Scenario: Stops at the first failure
- **GIVEN** `home-b`'s token is rejected
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it fails with `unauthorized` and makes no SSH call

### Requirement: Verify the HTTP side
Verify SHALL request `/api/config` with the context's token, failing with the connection errors. It SHALL then fail with `install_mismatch` when HA reports the `hassio` component on a `docker` context, or does not report it on a `haos` context.

#### Scenario: docker context on a HAOS host
- **GIVEN** `home-b` has `install` `docker` and HA reports the `hassio` component
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it fails with `install_mismatch`, and the hint suggests `hactl ctx set home-b --install haos`

### Requirement: Verify the SSH side
After the HTTP checks pass, and only when the context has `ssh`, verify SHALL log in over SSH, and fail with `ssh_failed` if it cannot. On `docker` it SHALL then fail with `container_not_running` when the container is not running or the SSH user cannot query it. It SHALL then fail with `config_dir_missing` when `<configDir>/.HA_VERSION` cannot be read.

#### Scenario: No SSH target
- **GIVEN** `home-b` has no `ssh`
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it makes no SSH call and succeeds once the HTTP checks pass

#### Scenario: Container stopped
- **GIVEN** a `docker` context whose container `homeassistant` is stopped
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `container_not_running`, naming the container and the SSH target

#### Scenario: Wrong config folder
- **GIVEN** `home-b`'s `configDir` does not contain `.HA_VERSION`
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it fails with `config_dir_missing`, naming the folder, and the hint suggests `hactl ctx set home-b --config-dir <path>`

### Requirement: Verify output
When every check passes, verify SHALL print as JSON the context name, `url`, `install`, and HA `version` and `state`. When the context has `ssh`, it SHALL also print `ssh`, `configDir`, and on `docker` the `container`. The token SHALL NOT appear in it.

#### Scenario: All checks pass
- **GIVEN** a working `haos` context `home-a`
- **WHEN** the user runs `hactl ctx verify home-a`
- **THEN** it exits with code 0 and prints `context`, `url`, `install`, `version`, `state`, `ssh` and `configDir`

#### Scenario: HTTP only
- **GIVEN** a working context `home-c` without `ssh`
- **WHEN** the user runs `hactl ctx verify home-c`
- **THEN** it exits with code 0 and prints `context`, `url`, `install`, `version` and `state`, without `ssh`, `configDir` or `container`
