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

### Requirement: Context shape
A context SHALL have a `name` matching `^[a-z0-9][a-z0-9-]*$`, an HTTP or HTTPS base `url` without a query or fragment, and an `install` object: `{ "type": "haos" }`, or `{ "type": "docker", "container": <name> }` with `container` required. The URL scheme is case-insensitive and a path prefix is allowed. It MAY have `ssh`, the SSH target as a string. A context without `ssh` has no SSH access. There are no defaults.

#### Scenario: haos
- **GIVEN** a context `{ "name": "home-a", "url": "https://a.example", "install": { "type": "haos" } }`
- **THEN** it is valid and has no SSH access

#### Scenario: url without a scheme
- **WHEN** the user runs `hactl ctx set home-a --url a.example:8123 --install haos`
- **THEN** it fails naming `url`, and nothing is written

#### Scenario: docker without a container
- **GIVEN** a context in `contexts.json` with `install` `{ "type": "docker" }`
- **WHEN** any command reads it
- **THEN** it fails with `config_error` naming the file and `container`

### Requirement: Create or update a context
`hactl ctx set <name>` SHALL create the context (requiring `--url` and `--install`, and `--container` for `docker`) or update only the given fields of an existing one, validating the result before writing, and print its entry. `--ssh` is optional. Changing `--install` to `haos` SHALL drop the container. It SHALL NOT change the selected context.

#### Scenario: Create
- **WHEN** the user runs `hactl ctx set home-b --url https://b.example --install docker --container ha --ssh lex@server`
- **THEN** `home-b` is saved with `install` `{ "type": "docker", "container": "ha" }` and `ssh` `lex@server`, its entry is printed, and the selected context is unchanged

#### Scenario: Partial update
- **GIVEN** `home-b` exists
- **WHEN** the user runs `hactl ctx set home-b --ssh lex@other`
- **THEN** only `ssh` changes

#### Scenario: Switch to haos
- **GIVEN** `home-b` is `docker` with container `ha`
- **WHEN** the user runs `hactl ctx set home-b --install haos`
- **THEN** `home-b` is saved with `install` `{ "type": "haos" }`

#### Scenario: Invalid input
- **WHEN** the name is invalid, `--url` or `--install` is missing on create, `--container` is missing for `docker`, or `--container` is given for `haos`
- **THEN** it fails with `usage_error` naming the problem, and nothing is written

### Requirement: ctx without a subcommand shows help
`hactl ctx` on its own SHALL print the help for the `ctx` commands and change nothing.

#### Scenario: Help
- **WHEN** the user runs `hactl ctx`
- **THEN** it prints the `ctx` help, listing every subcommand, and exits with code 0

### Requirement: List contexts
`hactl ctx list` SHALL print the entries of all contexts as a JSON array, in the order of `contexts.json`; an empty array when there are none.

#### Scenario: Active marker
- **GIVEN** contexts `home-a` and `home-b`, with `home-b` active
- **WHEN** the user runs `hactl ctx list`
- **THEN** both are listed and only `home-b` has `active`

#### Scenario: Unknown context selected
- **GIVEN** `/proj/.hactl.json` selects `nope`
- **WHEN** the user runs `hactl ctx list` in `/proj`
- **THEN** it fails with `context_not_found`, naming `/proj/.hactl.json`

### Requirement: Switch the global context
`hactl ctx use <name>` SHALL set `context` in the global `config.json` and print the context's entry. If a higher layer overrides it in the current folder, it SHALL still succeed, the entry SHALL have no `active`, and it SHALL warn on standard error, naming the override. There is no `hactl ctx <name>` shortcut.

#### Scenario: Switch
- **WHEN** the user runs `hactl ctx use home-a`
- **THEN** the global `context` is `home-a`, and the printed entry has `active` `{ "source": "global", "path": <config.json> }`

#### Scenario: Overridden by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** the user runs `hactl ctx use home-a` in `/proj`
- **THEN** the global `context` is `home-a`, the printed entry has no `active`, and a warning says `home-b` stays active here because of `/proj/.hactl.json`

#### Scenario: Name matches a subcommand
- **GIVEN** a context named `list`
- **WHEN** the user runs `hactl ctx use list`
- **THEN** the global `context` is `list`

#### Scenario: Bare name
- **WHEN** the user runs `hactl ctx home-a`
- **THEN** it fails with `usage_error` and the global `context` is unchanged

### Requirement: Select a context for a folder
`hactl ctx use <name> --project` SHALL set `context` in `.hactl.json` in the current folder, creating or replacing it, leave the global `config.json` unchanged, and print the context's entry. An existing `.hactl.json` that is invalid SHALL fail with `config_error` and stay unchanged.

#### Scenario: Create
- **GIVEN** `config.json` selects `home-a`
- **WHEN** the user runs `hactl ctx use home-b --project` in `/proj`
- **THEN** `/proj/.hactl.json` is `{ "context": "home-b" }`, `config.json` still selects `home-a`, and the printed entry has `active` `{ "source": "project", "path": "/proj/.hactl.json" }`

#### Scenario: Unknown context
- **WHEN** the user runs `hactl ctx use nope --project` in `/proj`
- **THEN** it fails with `context_not_found` and writes nothing

### Requirement: Delete a context
`hactl ctx delete <name>` SHALL remove the context and its token, and print the context's entry as it was before deleting. If the global `config.json` selects it, that selection SHALL be removed.

#### Scenario: Delete the selected context
- **GIVEN** `home-a` is selected globally and has a token
- **WHEN** the user runs `hactl ctx delete home-a`
- **THEN** the context, its token and the global selection are gone, and the printed entry has `token` `set` and `active` with source `global`

#### Scenario: Unknown context
- **WHEN** the user runs `hactl ctx delete nope`
- **THEN** it fails with `context_not_found` and lists the defined names

### Requirement: Store a token
`hactl ctx token-set <name>` SHALL read the token from a hidden prompt on a terminal, otherwise from standard input, store it in the OS keychain, and print the context's entry. On macOS, the service is `hactl` and the account is the context name; tokens containing characters other than ASCII letters, digits, `.`, `_` and `-` SHALL fail with `usage_error`. On Linux, the lookup attributes are `service=hactl` and `context=<name>`. Token storage is supported only on macOS and Linux.

#### Scenario: From standard input
- **WHEN** the user runs `printf %s "$T" | hactl ctx token-set home-b`
- **THEN** the token is stored for `home-b`, and the printed entry has `token` `set`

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
- **WHEN** the user runs `hactl ctx list`, `hactl ctx token-set home-b` or `hactl ctx verify` with `home-b` active
- **THEN** the token appears in none of the output

### Requirement: Commands resolve the active context
Commands that talk to HA SHALL use the active context and its token. Selection follows the [config specification](../config/spec.md#requirement-settings-layers). If nothing is selected, they SHALL fail with `no_context`. If a name is selected but not defined, they SHALL fail with `context_not_found` naming the selection's source. If the selected context has no token, they SHALL fail with `token_missing`, with a hint naming `hactl ctx token-set <name>`. These failures SHALL occur before any network or SSH call.

#### Scenario: No context selected
- **GIVEN** neither the nearest project file nor global settings selects a context
- **WHEN** a command that talks to HA runs
- **THEN** it fails with `no_context` and makes no network or SSH call

#### Scenario: Unknown context from a project file
- **GIVEN** `/proj/.hactl.json` selects `nope`
- **WHEN** a command that talks to HA runs in `/proj`
- **THEN** it fails with `context_not_found`, naming `/proj/.hactl.json`

#### Scenario: Missing token
- **GIVEN** `home-b` is active and has no token
- **WHEN** a command that talks to HA runs
- **THEN** it fails with `token_missing`, naming `hactl ctx token-set home-b`

### Requirement: Errors
Context commands SHALL follow the [shared CLI error contract](../cli-errors/spec.md).

#### Scenario: Error shape
- **WHEN** any command in this spec fails
- **THEN** standard error starts with the code, and standard output is empty

### Requirement: Verify a context
`hactl ctx verify` SHALL check the active context, and take no context name, by running the HTTP checks and then the SSH checks in a fixed order. It SHALL stop at the first failing check. Context and token errors SHALL occur before any check.

#### Scenario: Active context
- **GIVEN** `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it checks `home-b`

#### Scenario: Name given
- **WHEN** the user runs `hactl ctx verify home-b`
- **THEN** it fails with `usage_error` and makes no request or SSH call

#### Scenario: Missing token
- **GIVEN** `home-b` has no token, and `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `token_missing` and makes no request or SSH call

#### Scenario: Stops at the first failure
- **GIVEN** `home-b`'s token is rejected, and `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `unauthorized` and makes no SSH call

### Requirement: Verify the HTTP side
Verify SHALL request `/api/config` with the context's token, failing with the connection errors. It SHALL then fail with `install_mismatch` when HA reports the `hassio` component on a `docker` context, or does not report it on a `haos` context.

#### Scenario: docker context on a HAOS host
- **GIVEN** `home-b` has `install` `docker` and HA reports the `hassio` component, and `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `install_mismatch`, and the hint suggests `hactl ctx set home-b --install haos`

### Requirement: Verify the SSH side
After the HTTP checks pass, and only when the context has `ssh`, verify SHALL log in over SSH, and fail with `ssh_failed` if it cannot. On `docker` it SHALL then fail with `container_not_running` when the container is not running or the SSH user cannot query it. It SHALL then fail with `config_dir_missing` when `/config/.HA_VERSION` cannot be read: on the host for `haos`, inside the container for `docker`.

#### Scenario: No SSH target
- **GIVEN** `home-b` has no `ssh`, and `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it makes no SSH call and succeeds once the HTTP checks pass

#### Scenario: Container stopped
- **GIVEN** a `docker` context whose container `ha` is stopped
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `container_not_running`, naming the container and the SSH target

#### Scenario: No config folder on haos
- **GIVEN** a `haos` context whose SSH add-on has no `/config`
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `config_dir_missing`, and the hint says the SSH add-on must expose the Home Assistant config at `/config`

#### Scenario: Wrong config folder
- **GIVEN** a `docker` context whose container has no readable `/config/.HA_VERSION`
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `config_dir_missing`, and the hint suggests checking `--container`

### Requirement: Verify output
When every check passes, verify SHALL print only what HA reported: a JSON object with `version` and `state`. It SHALL NOT print the context's entry or the token.

#### Scenario: All checks pass
- **GIVEN** a working `haos` context `home-a` with SSH, and `home-a` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it exits with code 0 and prints `{ "version": "2026.11.3", "state": "RUNNING" }` as reported by HA

#### Scenario: HTTP only
- **GIVEN** a working context `home-c` without `ssh`, and `home-c` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it exits with code 0 and prints the same two fields, and nothing about SSH

### Requirement: Context entry
A context entry SHALL be a JSON object with `name`, `url` without a trailing slash, `install`, `ssh` when set, `token`, and `active` on the active context. Absent values SHALL be left out, never `null`. Commands that print one entry SHALL print it as an object; `ctx list` SHALL use the same shape for each entry in its array.

#### Scenario: docker with SSH
- **GIVEN** `home-b` has url `https://b.example/`, install `{ "type": "docker", "container": "ha" }` and ssh `lex@server`
- **WHEN** a command prints `home-b`
- **THEN** it has `url` `https://b.example`, `install` `{ "type": "docker", "container": "ha" }` and `ssh` `lex@server`

#### Scenario: No SSH
- **GIVEN** `home-c` has no `ssh`
- **WHEN** a command prints `home-c`
- **THEN** it has no `ssh` field

### Requirement: Token state in the entry
The entry's `token` SHALL be `set` when the keychain holds a token for the context, `missing` when it does not, and `unknown` when no keychain is available. Determining it SHALL NOT fail the command.

#### Scenario: No keychain
- **GIVEN** a machine without `security` or `secret-tool`
- **WHEN** the user runs `hactl ctx list`
- **THEN** it succeeds and every entry has `token` `unknown`

### Requirement: Active state in the entry
The entry SHALL have `active` only when the context is the active one: an object with the selection's `source` (`project` or `global`) and the file `path`.

#### Scenario: Selected by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** the user runs `hactl ctx list` in `/proj/sub`
- **THEN** `home-b` has `active` `{ "source": "project", "path": "/proj/.hactl.json" }` and no other entry has `active`

### Requirement: Remove SSH access
`hactl ctx set <name> --no-ssh` SHALL remove `ssh` from the context. Combining `--no-ssh` with `--ssh` SHALL fail with `usage_error`.

#### Scenario: Remove
- **GIVEN** `home-b` has ssh `lex@server`
- **WHEN** the user runs `hactl ctx set home-b --no-ssh`
- **THEN** `home-b` is saved without `ssh`, and its other fields are unchanged

#### Scenario: Conflicting flags
- **WHEN** the user runs `hactl ctx set home-b --no-ssh --ssh lex@server`
- **THEN** it fails with `usage_error`, and nothing is written

### Requirement: URL without credentials
A context `url` SHALL NOT contain a user name or password. `ctx set` SHALL reject one with `usage_error`, and a command reading one from `contexts.json` SHALL fail with `config_error`. Neither message SHALL repeat the user name or password.

#### Scenario: Setting a URL with a password
- **WHEN** the user runs `hactl ctx set home-b --url https://u:hunter2@b.example --install haos`
- **THEN** it fails with `usage_error` not containing `hunter2`, and nothing is written

#### Scenario: Stored URL with a password
- **GIVEN** `contexts.json` holds such a URL
- **WHEN** the user runs `hactl ctx list`
- **THEN** it fails with `config_error` naming the file and `url`, without the password

### Requirement: Error codes
Expected failures from context commands SHALL use `usage_error`, `config_error`, `context_not_found`, `no_context`, `token_missing`, `keychain_unavailable`, the connection codes, `install_mismatch`, `container_not_running` or `config_dir_missing`, as applicable. Unexpected failures follow the [shared CLI error contract](../cli-errors/spec.md).

#### Scenario: Undefined context
- **GIVEN** the selected context is not defined
- **WHEN** a command that talks to Home Assistant runs
- **THEN** it fails with `context_not_found` and makes no network or SSH call
