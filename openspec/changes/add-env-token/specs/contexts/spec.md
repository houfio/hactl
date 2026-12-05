# Spec Delta

## ADDED Requirements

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

## RENAMED Requirements

- FROM: `### Requirement: Tokens stay in the keychain`
- TO: `### Requirement: Tokens are never exposed`

## MODIFIED Requirements

### Requirement: Tokens are never exposed
A token SHALL NOT be written to any file by hactl, printed by any command, or passed in any process argument list. A stored token SHALL live only in the OS keychain.

#### Scenario: Not in output
- **GIVEN** `home-b` has a stored token
- **WHEN** the user runs `hactl ctx list`, `hactl ctx token-set home-b` or `hactl ctx verify` with `home-b` active
- **THEN** the token appears in none of the output

#### Scenario: Environment token not in output
- **GIVEN** `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` set
- **WHEN** the user runs `hactl ctx list` or `hactl ctx verify`
- **THEN** the value of `HACTL_TOKEN` appears in none of the output

### Requirement: Commands resolve the active context
Commands that talk to HA SHALL use the active context and its token: `HACTL_TOKEN` when it applies to that context, otherwise the keychain's. Selection follows the config specification. If nothing is selected, they SHALL fail with `no_context`. If a name is selected but not defined, they SHALL fail with `context_not_found` naming the file or `HACTL_CONTEXT`. If the selected context has no token, they SHALL fail with `token_missing`, with a hint naming `hactl ctx token-set <name>` and `HACTL_TOKEN`. These failures SHALL occur before any network or SSH call.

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
