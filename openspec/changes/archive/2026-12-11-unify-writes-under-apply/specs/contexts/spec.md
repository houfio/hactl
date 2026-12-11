## MODIFIED Requirements

### Requirement: Context shape
A context SHALL have a `name` matching `^[a-z0-9][a-z0-9-]*$`, an HTTP or HTTPS base `url` without a query, fragment or credentials, and an `install` object: `{ "type": "haos" }`, or `{ "type": "docker", "container": <name> }` with `container` required. The URL scheme is case-insensitive and a path prefix is allowed. It MAY have `ssh`, an SSH target. A context without `ssh` has no SSH access. There are no defaults.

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
- **GIVEN** a context in `contexts.json` with a `components` field, which contexts no longer have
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
`hactl ctx set <name>` SHALL create the context (requiring `--url` and `--install`, and `--container` for `docker`) or update only the given fields of an existing one, validating the result before writing, and print its entry. `--ssh` is optional and `--no-ssh` removes it. Changing `--install` to `haos` SHALL drop the container. It SHALL NOT change the selected context.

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
- **WHEN** the user runs `hactl ctx set home-b --component my_integration`
- **THEN** it fails with `usage_error`, as contexts have no component allowlist, and nothing is written

#### Scenario: Invalid input
- **WHEN** the name is invalid, `--url` or `--install` is missing on create, `--container` is missing for `docker`, or `--container` is given for `haos`
- **THEN** it fails with `usage_error` naming the problem, and nothing is written

#### Scenario: Remove SSH access
- **GIVEN** `home-b` has ssh `user@server`
- **WHEN** the user runs `hactl ctx set home-b --no-ssh`
- **THEN** `home-b` is saved without `ssh`, and its other fields are unchanged

#### Scenario: Conflicting SSH flags
- **WHEN** the user runs `hactl ctx set home-b --no-ssh --ssh user@server`
- **THEN** it fails with `usage_error`, and nothing is written

### Requirement: State folder
The hactl state folder SHALL be `$XDG_STATE_HOME/hactl`, or `~/.local/state/hactl` when `XDG_STATE_HOME` is unset or empty. It holds `sync/` for `hactl sync` state. Folders SHALL be created with mode `0700`, and files SHALL be written atomically with mode `0600`.

#### Scenario: XDG state set
- **GIVEN** `XDG_STATE_HOME=/tmp/s`
- **THEN** the state folder is `/tmp/s/hactl`

#### Scenario: Empty XDG state treated as unset
- **GIVEN** `XDG_STATE_HOME=""`
- **THEN** the state folder is `~/.local/state/hactl`
