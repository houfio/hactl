# Spec Delta

## MODIFIED Requirements

### Requirement: Context shape
A context SHALL have a `name` matching `^[a-z0-9][a-z0-9-]*$`, a `mode` of `read-only` or `read-write` and an HTTP or HTTPS base `url` without a query, fragment or credentials. The URL scheme is case-insensitive and a path prefix is allowed. Optional `ssh` SHALL contain a nonempty `target` and `install` (`haos` or `docker`), with a nonempty `container` required only for Docker and forbidden otherwise. A context without `ssh` has no SSH access. There are no defaults.

#### Scenario: API only
- **GIVEN** a context `{ "name": "home-a", "mode": "read-only", "url": "https://a.example" }`
- **THEN** it is valid and has no SSH access

#### Scenario: url without a scheme
- **WHEN** running `hactl context set home-a --url a.example:8123 --mode read-only`
- **THEN** it fails naming `url`, and nothing is written

#### Scenario: docker without a container
- **GIVEN** a context in `contexts.json` with `ssh` `{ "target": "host", "install": "docker" }`
- **WHEN** any command reads it
- **THEN** it fails with `config_error` naming the file and `container`

#### Scenario: Invalid component domain
- **GIVEN** a context in `contexts.json` with a `components` field, which contexts no longer have
- **WHEN** any command reads it
- **THEN** it fails with `config_error` naming the file and `components`

#### Scenario: Setting a URL with a password
- **WHEN** running `hactl context set home-b --url https://u:hunter2@b.example --mode read-only`
- **THEN** it fails with `usage_error` not containing `hunter2`, and nothing is written

#### Scenario: Stored URL with a password
- **GIVEN** `contexts.json` holds such a URL
- **WHEN** running `hactl context list`
- **THEN** it fails with `config_error` naming the file and `url`, without the password

#### Scenario: Missing or unknown stored mode
- **GIVEN** any entry lacks `mode` or has an unsupported value
- **WHEN** a command loads `contexts.json`, including `context set`
- **THEN** it fails with `config_error` naming the file and `mode`, without rewriting it
- **AND** context help explains how to add a valid mode manually to each affected entry

### Requirement: Create or update a context
`hactl context set <name>` SHALL require `--url` and `--mode` on creation, update only supplied fields, validate before saving and print the entry. Adding `--ssh` requires `--install`; changing to `haos` drops the container. `--no-ssh` removes all SSH settings and conflicts with all SSH options. With no profiles and no global settings file, creation SHALL select the profile globally. Otherwise selection SHALL remain unchanged.

#### Scenario: First connection
- **GIVEN** no profiles or settings
- **WHEN** running `hactl context set home-a --url https://a.example --mode read-only`
- **THEN** `home-a` becomes the global choice and its entry reports that selection

#### Scenario: Create another profile
- **GIVEN** `home-a` is selected globally
- **WHEN** running `hactl context set home-b --url https://b.example --install docker --container ha --mode read-only --ssh user@server`
- **THEN** `home-b` is saved with `mode` `read-only`, `ssh` `{ "target": "user@server", "install": "docker", "container": "ha" }`, its entry is printed, and the selected context is unchanged

#### Scenario: Change only the mode
- **GIVEN** `home-b` is read-only
- **WHEN** running `hactl context set home-b --mode read-write`
- **THEN** only its mode changes and the printed entry reports `read-write`

#### Scenario: Partial update
- **GIVEN** `home-b` has SSH configured
- **WHEN** running `hactl context set home-b --ssh user@other`
- **THEN** only `ssh.target` changes

#### Scenario: Switch to haos
- **GIVEN** `home-b` is `docker` with container `ha`
- **WHEN** running `hactl context set home-b --install haos`
- **THEN** `home-b` keeps its SSH target with `ssh.install` set to `haos` and no container

#### Scenario: Component allowlist
- **WHEN** running `hactl context set home-b --component my_integration`
- **THEN** it fails with `usage_error`, as contexts have no component allowlist, and nothing is written

#### Scenario: Invalid input
- **WHEN** the name is invalid, `--mode` is invalid, `--url` or `--mode` is missing on create, SSH settings lack a target or installation type, `--container` is missing for `docker`, or `--container` is given for `haos`
- **THEN** it fails with `usage_error` naming the problem, and nothing is written

#### Scenario: Remove SSH access
- **GIVEN** `home-b` has ssh `user@server`
- **WHEN** running `hactl context set home-b --no-ssh`
- **THEN** `home-b` is saved without `ssh`, and its other fields are unchanged

#### Scenario: Conflicting SSH flags
- **WHEN** running `hactl context set home-b --no-ssh --ssh user@server`
- **THEN** it fails with `usage_error`, and nothing is written

### Requirement: Context entries
A context entry SHALL be `{ name, url, mode, ssh, token, active }` with `url` without a trailing slash and absent values left out. `token` SHALL be `env` when `HACTL_TOKEN` applies, else `set`, `missing`, or `unknown` without a keychain, and determining it never fails. `active` SHALL appear only on the active context, holding its `source` (`env`, `project` or `global`) and, for files, the `path`.

#### Scenario: Selected by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** running `hactl context list` in `/proj/sub`
- **THEN** `home-b` has `active` `{ "source": "project", "path": "/proj/.hactl.json" }` and no other entry has `active`

#### Scenario: No keychain
- **GIVEN** a machine without a keychain tool and no `HACTL_TOKEN`
- **WHEN** running `hactl context list`
- **THEN** it succeeds and every entry has its saved `mode` and `token` `unknown`

## ADDED Requirements

### Requirement: Context access mode
After selecting the active profile, hactl SHALL reject commands that can change HA under `read-only` before resolving credentials, contacting HA or invoking SSH. The CLI command effects classification determines access. Reads, local changes and supported dry runs SHALL remain available. No flag or environment variable SHALL override the selected profile's mode. `read-write` SHALL retain normal validation and HA permission checks.

#### Scenario: Refuse before authentication
- **GIVEN** a read-only profile with no usable credentials
- **WHEN** running `hactl restart`
- **THEN** it fails with `read_only` without consulting the keychain or attempting authentication

#### Scenario: Forced push with an environment token
- **GIVEN** `HACTL_CONTEXT` selects a read-only profile and `HACTL_TOKEN` is set
- **WHEN** running a valid `hactl sync push --force`
- **THEN** it fails with `read_only` naming the context, makes no remote request and leaves the lock unchanged

#### Scenario: Local changes and preview
- **GIVEN** a read-only context with sufficient permissions
- **WHEN** pulling an automation, editing it locally and previewing `sync push --dry-run`
- **THEN** the pull writes the local file and lock and the preview reports the edit without changing HA

#### Scenario: Read-only access over SSH
- **GIVEN** a read-only profile with working SSH access
- **WHEN** running `init packages --dry-run` and then `init packages`
- **THEN** the preview can inspect the installation but the second invocation fails with `read_only` before SSH

#### Scenario: Stateful inspection
- **GIVEN** a read-only context
- **WHEN** listing available handlers and then requesting a pending step with `flow show`
- **THEN** discovery is allowed but `flow show` fails with `read_only` without advancing the flow

#### Scenario: Response-only service
- **GIVEN** a read-only context
- **WHEN** invoking `call` without `--dry-run` for a service that only returns data
- **THEN** it fails with `read_only` without calling the service
