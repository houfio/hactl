# Spec Delta

## MODIFIED Requirements

### Requirement: Context shape
A context SHALL have a `name` matching `^[a-z0-9][a-z0-9-]*$`, an HTTP or HTTPS base `url` without a query or fragment, and an `install` object: `{ "type": "haos" }`, or `{ "type": "docker", "container": <name> }` with `container` required. The URL scheme is case-insensitive and a path prefix is allowed. It MAY have `ssh`, the SSH target as a string, and `components`, an array of custom component domains matching `^[a-z0-9_]+$`. A context without `ssh` has no SSH access. There are no defaults.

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

### Requirement: Create or update a context
`hactl ctx set <name>` SHALL create the context (requiring `--url` and `--install`, and `--container` for `docker`) or update only the given fields of an existing one, validating the result before writing, and print its entry. `--ssh` is optional. Repeatable `--component <domain>` SHALL replace the allowlist and `--no-components` SHALL clear it. Changing `--install` to `haos` SHALL drop the container. It SHALL NOT change the selected context.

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
