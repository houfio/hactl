# contexts Specification

## Purpose

Lets a user or agent define the Home Assistant instances `hactl` can talk to, choose one, and keep each instance's token in the OS keychain where neither files nor command output can expose it. Settings resolve from the nearest project file and the global settings file, keeping anything that could redirect a token or run code out of a project folder's reach. The hactl config folder holds `contexts.json` and `config.json`; the state folder holds private recovery data.

## Requirements

### Requirement: Config folder
The hactl config folder SHALL be `$XDG_CONFIG_HOME/hactl`, or `~/.config/hactl` when that variable is unset or empty. It holds `contexts.json` and `config.json`.

#### Scenario: XDG set
- **GIVEN** `XDG_CONFIG_HOME=/tmp/x`
- **THEN** the config folder is `/tmp/x/hactl`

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
A context SHALL have a `name` matching `^[a-z0-9][a-z0-9-]*$`, an HTTP or HTTPS base `url` without a query, fragment or credentials, and an `install` object: `{ "type": "haos" }`, or `{ "type": "docker", "container": <name> }` with `container` required. The URL scheme is case-insensitive and a path prefix is allowed. It MAY have `ssh`, an SSH target, and `components`, an array of custom-component domains matching `^[a-z0-9_]+$`. A context without `ssh` has no SSH access. There are no defaults.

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

#### Scenario: Invalid component domain
- **GIVEN** a context in `contexts.json` with `components` `["../x"]`
- **WHEN** any command reads it
- **THEN** it fails with `config_error` naming the file and `components`

#### Scenario: Setting a URL with a password
- **WHEN** the user runs `hactl ctx set home-b --url https://u:hunter2@b.example --install haos`
- **THEN** it fails with `usage_error` not containing `hunter2`, and nothing is written

#### Scenario: Stored URL with a password
- **GIVEN** `contexts.json` holds such a URL
- **WHEN** the user runs `hactl ctx list`
- **THEN** it fails with `config_error` naming the file and `url`, without the password

### Requirement: Create or update a context
`hactl ctx set <name>` SHALL create the context (requiring `--url` and `--install`, and `--container` for `docker`) or update only the given fields of an existing one, validating the result before writing, and print its entry. `--ssh` is optional and `--no-ssh` removes it. Repeatable `--component <domain>` SHALL replace the allowlist and `--no-components` SHALL clear it. Changing `--install` to `haos` SHALL drop the container. It SHALL NOT change the selected context.

#### Scenario: Create
- **WHEN** the user runs `hactl ctx set home-b --url https://b.example --install docker --container ha --ssh user@server`
- **THEN** `home-b` is saved with `install` `{ "type": "docker", "container": "ha" }` and `ssh` `user@server`, its entry is printed, and the selected context is unchanged

#### Scenario: Partial update
- **GIVEN** `home-b` exists
- **WHEN** the user runs `hactl ctx set home-b --ssh user@other`
- **THEN** only `ssh` changes

#### Scenario: Switch to haos
- **GIVEN** `home-b` is `docker` with container `ha`
- **WHEN** the user runs `hactl ctx set home-b --install haos`
- **THEN** `home-b` is saved with `install` `{ "type": "haos" }`

#### Scenario: Component allowlist
- **WHEN** the user runs `hactl ctx set home-b --component my_integration --component other_one`
- **THEN** `home-b` is saved with `components` `["my_integration", "other_one"]` and nothing else changes

#### Scenario: Invalid input
- **WHEN** the name is invalid, `--url` or `--install` is missing on create, `--container` is missing for `docker`, `--container` is given for `haos`, or `--component` is combined with `--no-components`
- **THEN** it fails with `usage_error` naming the problem, and nothing is written

#### Scenario: Remove SSH access
- **GIVEN** `home-b` has ssh `user@server`
- **WHEN** the user runs `hactl ctx set home-b --no-ssh`
- **THEN** `home-b` is saved without `ssh`, and its other fields are unchanged

#### Scenario: Conflicting SSH flags
- **WHEN** the user runs `hactl ctx set home-b --no-ssh --ssh user@server`
- **THEN** it fails with `usage_error`, and nothing is written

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
`hactl ctx use <name>` SHALL set `context` in the global `config.json` and print the context's entry. If a higher layer overrides it in the current folder, a `.hactl.json` or `HACTL_CONTEXT`, it SHALL still succeed, the entry SHALL have no `active`, and it SHALL warn on standard error, naming the override. There is no `hactl ctx <name>` shortcut.

#### Scenario: Switch
- **WHEN** the user runs `hactl ctx use home-a`
- **THEN** the global `context` is `home-a`, and the printed entry has `active` `{ "source": "global", "path": <config.json> }`

#### Scenario: Overridden by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** the user runs `hactl ctx use home-a` in `/proj`
- **THEN** the global `context` is `home-a`, the printed entry has no `active`, and a warning says `home-b` stays active here because of `/proj/.hactl.json`

#### Scenario: Overridden by the environment
- **GIVEN** `HACTL_CONTEXT=home-b`
- **WHEN** the user runs `hactl ctx use home-a`
- **THEN** the global `context` is `home-a`, the printed entry has no `active`, and a warning says `home-b` stays active because of `HACTL_CONTEXT`

#### Scenario: Name matches a subcommand
- **GIVEN** a context named `list`
- **WHEN** the user runs `hactl ctx use list`
- **THEN** the global `context` is `list`

#### Scenario: Bare name
- **WHEN** the user runs `hactl ctx home-a`
- **THEN** it fails with `usage_error` and the global `context` is unchanged

### Requirement: Select a context for a folder
`hactl ctx use <name> --project` SHALL set `context` in `.hactl.json` in the current folder, creating or replacing it, leave the global `config.json` unchanged, and print the context's entry. An existing `.hactl.json` that is invalid SHALL fail with `config_error` and stay unchanged. When `HACTL_CONTEXT` selects another context, it SHALL still succeed, the entry SHALL have no `active`, and it SHALL warn on standard error, naming `HACTL_CONTEXT`.

#### Scenario: Create
- **GIVEN** `config.json` selects `home-a`
- **WHEN** the user runs `hactl ctx use home-b --project` in `/proj`
- **THEN** `/proj/.hactl.json` is `{ "context": "home-b" }`, `config.json` still selects `home-a`, and the printed entry has `active` `{ "source": "project", "path": "/proj/.hactl.json" }`

#### Scenario: Unknown context
- **WHEN** the user runs `hactl ctx use nope --project` in `/proj`
- **THEN** it fails with `context_not_found` and writes nothing

#### Scenario: Overridden by the environment
- **GIVEN** `HACTL_CONTEXT=home-a`
- **WHEN** the user runs `hactl ctx use home-b --project` in `/proj`
- **THEN** `/proj/.hactl.json` is `{ "context": "home-b" }`, the printed entry has no `active`, and a warning names `HACTL_CONTEXT`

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

### Requirement: Tokens are never exposed
A token SHALL NOT be written to any file by hactl, printed by any command, or passed in any process argument list. A stored token SHALL live only in the OS keychain. When the literal token of the active context appears in anything hactl prints or writes, including values, log lines and error messages that come from the instance, it SHALL be replaced by `REDACTED`. No other value is redacted.

#### Scenario: Not in output
- **GIVEN** `home-b` has a stored token
- **WHEN** the user runs `hactl ctx list`, `hactl ctx token-set home-b` or `hactl ctx verify` with `home-b` active
- **THEN** the token appears in none of the output

#### Scenario: Environment token not in output
- **GIVEN** `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` set
- **WHEN** the user runs `hactl ctx list` or `hactl ctx verify`
- **THEN** the value of `HACTL_TOKEN` appears in none of the output

#### Scenario: Token logged by the instance
- **GIVEN** the instance logged the active context's token without any label
- **WHEN** the user runs `hactl logs`
- **THEN** the token is printed as `REDACTED`

#### Scenario: Other credentials are printed
- **GIVEN** an automation config contains a webhook ID
- **WHEN** the user runs `hactl get automations evening_lights`
- **THEN** the webhook ID is printed unchanged

### Requirement: Settings layers
Each setting SHALL take its value from the nearest project `.hactl.json` only — the first regular file found searching upward to the filesystem root, with no stacking — then from the global `config.json` if that file is absent or omits it, then from the built-in default. A missing `config.json` counts as empty. No flag sets a setting, and no environment variable does, except `HACTL_CONTEXT` for `context`.

#### Scenario: Project file over global
- **GIVEN** `config.json` selects `home-a` and `.hactl.json` selects `home-b`
- **THEN** `home-b` is used

#### Scenario: Parent folder
- **GIVEN** `/proj/.hactl.json` exists
- **WHEN** a command runs in `/proj/a/b`
- **THEN** `/proj/.hactl.json` applies

#### Scenario: No stacking
- **GIVEN** `/proj/.hactl.json` and `/proj/sub/.hactl.json` both exist
- **WHEN** a command runs in `/proj/sub`
- **THEN** only `/proj/sub/.hactl.json` applies

### Requirement: The context setting
The settings schema SHALL contain `context`, the name of the active context, set globally with `hactl ctx use` or per folder with a `.hactl.json`. A non-empty `HACTL_CONTEXT` SHALL select the context without reading or validating either file for selection; an empty one SHALL count as unset. Explicit reads for other purposes still follow the strict settings schema. No flag selects a hactl connection profile.

#### Scenario: Environment selects the context
- **GIVEN** `config.json` selects `home-a`, `.hactl.json` selects `home-b`, and `HACTL_CONTEXT=home-c`
- **THEN** `home-c` is used

#### Scenario: Environment ignored
- **GIVEN** `config.json` selects `home-a`, `HACTL_TOKEN` is set and `HACTL_CONTEXT` is not
- **THEN** `home-a` is the selected context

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

### Requirement: Safe file writes
`hactl` SHALL write `contexts.json` and `config.json` atomically, requesting mode 0700 when creating the config folder and 0600 when creating the files. The umask may further restrict these modes, and an existing config folder's permissions are unchanged. It SHALL write `.hactl.json` only for `hactl ctx use --project`, atomically and with the user's default file mode.

#### Scenario: First write
- **GIVEN** the config folder does not exist
- **WHEN** the user runs `hactl ctx set home-b ...`
- **THEN** the folder's permissions are no broader than 0700 and `contexts.json`'s are no broader than 0600

### Requirement: State folder
The hactl state folder SHALL be `$XDG_STATE_HOME/hactl`, or `~/.local/state/hactl` when `XDG_STATE_HOME` is unset or empty. It holds `backups/` for the backups `apply` and `components push` write for `rollback`, `components/` for `hactl components` locks, `sync/` for `hactl sync` state, and any other subfolder a capability defines for its private recovery data. Folders SHALL be created with mode `0700`, and files SHALL be written atomically with mode `0600`.

#### Scenario: XDG state set
- **GIVEN** `XDG_STATE_HOME=/tmp/s`
- **THEN** the state folder is `/tmp/s/hactl`

#### Scenario: Empty XDG state treated as unset
- **GIVEN** `XDG_STATE_HOME=""`
- **THEN** the state folder is `~/.local/state/hactl`

### Requirement: Commands resolve the active context
Commands that talk to HA SHALL use the active context and its token: `HACTL_TOKEN` when it applies, otherwise the keychain's. Selection follows the settings layers' `context` setting. No selection fails with `no_context`; an undefined name fails with `context_not_found` naming the file or `HACTL_CONTEXT`; no token fails with `token_missing`, hinting `hactl ctx token-set <name>` and `HACTL_TOKEN`. These failures SHALL occur before any network or SSH call.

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

### Requirement: Verify a context
`hactl ctx verify` SHALL check the active context, and take no context name, by running the HTTP checks, then the WebSocket check, and then the SSH checks in a fixed order. It SHALL stop at the first failing check. Context and token errors SHALL occur before any check.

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
- **THEN** it fails with `unauthorized` and makes no WebSocket or SSH call

### Requirement: Verify the HTTP side
Verify SHALL request `/api/config` with the context's token, failing with the connection errors. It SHALL then fail with `install_mismatch` when HA reports the `hassio` component on a `docker` context, or does not report it on a `haos` context.

#### Scenario: docker context on a HAOS host
- **GIVEN** `home-b` has `install` `docker` and HA reports the `hassio` component, and `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `install_mismatch`, and the hint suggests `hactl ctx set home-b --install haos`

### Requirement: Verify the WebSocket side
After the HTTP checks pass, verify SHALL open a WebSocket connection to the context's URL and authenticate with its token, failing with the connection errors if it cannot, and close the connection before continuing.

#### Scenario: WebSocket failure stops before SSH
- **GIVEN** `home-b` has `ssh`, its HTTP check passes, and the WebSocket endpoint is unreachable
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it fails with `unreachable` and makes no SSH call

### Requirement: Verify the SSH side
After the HTTP and WebSocket checks pass, and only when the context has `ssh`, verify SHALL log in over SSH, and fail with `ssh_failed` if it cannot. On `docker` it SHALL then fail with `container_not_running` when the container is not running or the SSH user cannot query it. It SHALL then fail with `config_dir_missing` when `/config/.HA_VERSION` cannot be read: on the host for `haos`, inside the container for `docker`.

#### Scenario: No SSH target
- **GIVEN** `home-b` has no `ssh`, and `home-b` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it makes no SSH call and succeeds once the HTTP and WebSocket checks pass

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
When every check passes, verify SHALL print a JSON object of boolean check results: `{ "http": true, "websocket": true }` when the context has no `ssh`, or `{ "http": true, "websocket": true, "ssh": true }` when it has `ssh`. It SHALL NOT print the context's entry, the token, or HA state.

#### Scenario: All checks pass
- **GIVEN** a working `haos` context `home-a` with `ssh`, and `home-a` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it exits with code 0 and prints `{ "http": true, "websocket": true, "ssh": true }`

#### Scenario: Without SSH
- **GIVEN** a working context `home-c` without `ssh`, and `home-c` is active
- **WHEN** the user runs `hactl ctx verify`
- **THEN** it exits with code 0 and prints `{ "http": true, "websocket": true }`, omitting `ssh`

### Requirement: Context entry
A context entry SHALL be a JSON object with `name`, `url` without a trailing slash, `install`, `ssh` when set, `token`, and `active` on the active context. Absent values SHALL be left out, never `null`. Commands that print one entry SHALL print it as an object; `ctx list` SHALL use the same shape for each entry in its array.

#### Scenario: docker with SSH
- **GIVEN** `home-b` has url `https://b.example/`, install `{ "type": "docker", "container": "ha" }` and ssh `user@server`
- **WHEN** a command prints `home-b`
- **THEN** it has `url` `https://b.example`, `install` `{ "type": "docker", "container": "ha" }` and `ssh` `user@server`

#### Scenario: No SSH
- **GIVEN** `home-c` has no `ssh`
- **WHEN** a command prints `home-c`
- **THEN** it has no `ssh` field

### Requirement: Token state in the entry
The entry's `token` SHALL be `env` when `HACTL_TOKEN` applies to the context, otherwise `set` when the keychain holds a token for it, `missing` when it does not, and `unknown` when no keychain is available. Determining it SHALL NOT fail the command, also when `HACTL_TOKEN` is set without `HACTL_CONTEXT`, which applies it to no context.

#### Scenario: No keychain
- **GIVEN** a machine without `security` or `secret-tool`, and no `HACTL_TOKEN`
- **WHEN** the user runs `hactl ctx list`
- **THEN** it succeeds and every entry has `token` `unknown`

#### Scenario: Environment token
- **GIVEN** a machine without a keychain, contexts `home-a` and `home-b`, `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` set
- **WHEN** the user runs `hactl ctx list`
- **THEN** `home-b` has `token` `env` and `home-a` has `token` `unknown`

#### Scenario: Token without a context
- **GIVEN** `home-a` has a stored token, `HACTL_TOKEN` is set and `HACTL_CONTEXT` is not
- **WHEN** the user runs `hactl ctx list`
- **THEN** it succeeds and `home-a` has `token` `set`

### Requirement: Active state in the entry
The entry SHALL have `active` only when the context is the active one: an object with the selection's `source` (`env`, `project` or `global`) and, for `project` and `global`, the file `path`.

#### Scenario: Selected by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** the user runs `hactl ctx list` in `/proj/sub`
- **THEN** `home-b` has `active` `{ "source": "project", "path": "/proj/.hactl.json" }` and no other entry has `active`

#### Scenario: Selected by the environment
- **GIVEN** `/proj/.hactl.json` selects `home-b` and `HACTL_CONTEXT=home-a`
- **WHEN** the user runs `hactl ctx list` in `/proj`
- **THEN** `home-a` has `active` `{ "source": "env" }` and no other entry has `active`

### Requirement: Token from the environment
A non-empty `HACTL_TOKEN` SHALL be the token of the context named by `HACTL_CONTEXT`, with one trailing newline removed. For that context, HA authentication and token status lookups SHALL NOT use the keychain. `HACTL_TOKEN` SHALL NOT apply to any other context, nor when the context is selected by a file. An empty `HACTL_TOKEN` SHALL count as unset. Explicit credential changes in `ctx token-set` and `ctx delete` SHALL still operate on the keychain and leave the environment unchanged.

#### Scenario: Headless use
- **GIVEN** a machine without `security` or `secret-tool`, a context `home-b`, `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` set
- **WHEN** a command that talks to HA runs
- **THEN** it uses `home-b` with the token from `HACTL_TOKEN`, and runs no keychain tool

#### Scenario: Environment token wins over the keychain
- **GIVEN** `home-b` has a stored token, `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` set
- **WHEN** a command that talks to HA runs
- **THEN** it sends the token from `HACTL_TOKEN`

#### Scenario: Token without a context
- **GIVEN** `HACTL_TOKEN` is set, `HACTL_CONTEXT` is not, and `config.json` selects `home-a`
- **WHEN** a command that talks to HA runs
- **THEN** it fails with `usage_error` saying `HACTL_TOKEN` needs `HACTL_CONTEXT`, and makes no network call and no keychain call

#### Scenario: Context without a token
- **GIVEN** `home-b` has a stored token, `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` is unset
- **WHEN** a command that talks to HA runs
- **THEN** it uses `home-b` with the stored token

#### Scenario: Storing a token is unaffected
- **GIVEN** `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` set
- **WHEN** the user runs `printf %s "$T" | hactl ctx token-set home-b`
- **THEN** `$T` is stored in the keychain for `home-b`, and the printed entry has `token` `env`

#### Scenario: Deleting a context with an environment token
- **GIVEN** `HACTL_CONTEXT=home-b`, `HACTL_TOKEN` is set, and `home-b` has a stored token
- **WHEN** the user runs `hactl ctx delete home-b`
- **THEN** the stored token and context are removed, the pre-deletion entry has `token` `env` and `active` with source `env`, and the unchanged environment selection now names an undefined context

### Requirement: Child processes do not inherit the token
Processes that `hactl` starts, such as `ssh`, `security`, `secret-tool` and a downloaded binary, SHALL NOT receive `HACTL_TOKEN` in their environment.

#### Scenario: SSH
- **GIVEN** `HACTL_TOKEN` is set and the active context has `ssh`
- **WHEN** the user runs `hactl ctx verify`
- **THEN** the environment of `ssh` has no `HACTL_TOKEN`
