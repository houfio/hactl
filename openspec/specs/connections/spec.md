# connections Specification

## Purpose

Define how users select and verify Home Assistant connections, store credentials and reach an instance over HTTP, WebSocket or SSH.

## Requirements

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

### Requirement: Store a token
`hactl context login <name> --token` SHALL read a long-lived token from a hidden terminal prompt or stdin and use the verified login procedure. On macOS use service `hactl`, account `<name>`; reject characters outside ASCII letters, digits, `.`, `_` and `-` with `usage_error`. Linux uses `service=hactl` and `context=<name>`. Only macOS and Linux support storage.

#### Scenario: From standard input
- **WHEN** running `printf %s "$T" | hactl context login home-b --token`
- **THEN** the verified token is stored for `home-b`, and the printed entry has `auth` `token`

#### Scenario: Token as a flag
- **WHEN** running `hactl context login home-b --token abc`
- **THEN** it fails with `usage_error` without echoing the supplied value

#### Scenario: Empty input
- **WHEN** standard input is empty
- **THEN** it fails with `usage_error` and stores nothing

#### Scenario: No keychain
- **GIVEN** a machine without `security` or `secret-tool`
- **WHEN** running `hactl context login home-b --token`
- **THEN** it fails with `keychain_unavailable` naming the missing tool, and writes no file

### Requirement: Tokens are never exposed
hactl SHALL persist credentials only in the OS keychain. Tokens, credential envelopes, authorization codes and PKCE verifiers SHALL NOT appear in files, process arguments, diagnostics or output. Replace loaded credential literals with `REDACTED` in output and exports, including HA messages. Other values remain unchanged.

#### Scenario: Not in output
- **GIVEN** `home-b` has a stored token
- **WHEN** running `hactl context list`, `hactl context login home-b --token` or `hactl context verify` with `home-b` active
- **THEN** the token appears in none of the output

#### Scenario: Environment token not in output
- **GIVEN** `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` set
- **WHEN** running `hactl context list` or `hactl context verify`
- **THEN** the value of `HACTL_TOKEN` appears in none of the output

#### Scenario: Token logged by the instance
- **GIVEN** the instance logged the active context's token without any label
- **WHEN** running `hactl logs`
- **THEN** the token is printed as `REDACTED`

#### Scenario: Other credentials are printed
- **GIVEN** an automation config contains a webhook ID
- **WHEN** running `hactl get automation evening_lights`
- **THEN** the webhook ID is printed unchanged

### Requirement: Commands resolve the active context
Except for explicit login and logout, commands contacting HA SHALL check active context mode before resolving credentials or refreshing. Prefer applicable `HACTL_TOKEN` over storage. Before any network or SSH call fail with `no_context` for no selection, `context_not_found` naming the source for an unknown name or `token_missing` hinting `hactl context login <name>` and `HACTL_TOKEN` for permitted operations without credentials.

#### Scenario: No context selected
- **GIVEN** neither the environment, the nearest project file nor global settings selects a context
- **WHEN** an operation using the active context runs
- **THEN** it fails with `no_context` and makes no network or SSH call

#### Scenario: Unknown context from a project file
- **GIVEN** `/proj/.hactl.json` selects `nope`
- **WHEN** an operation using the active context runs in `/proj`
- **THEN** it fails with `context_not_found`, naming `/proj/.hactl.json`

#### Scenario: Missing token
- **GIVEN** `home-b` is active, has no stored token, and `HACTL_TOKEN` does not apply to it
- **WHEN** an operation using the active context runs
- **THEN** it fails with `token_missing`, naming `hactl context login home-b` and `HACTL_TOKEN`

### Requirement: Verify a context
`hactl context verify` SHALL check the active context, and take no context name, by running the HTTP checks, then the WebSocket check, and then the SSH checks in a fixed order. It SHALL stop at the first failing check. Context and token errors SHALL occur before any check.

#### Scenario: Active context
- **GIVEN** `home-b` is active
- **WHEN** running `hactl context verify`
- **THEN** it checks `home-b`

#### Scenario: Name given
- **WHEN** running `hactl context verify home-b`
- **THEN** it fails with `usage_error` and makes no request or SSH call

#### Scenario: Missing token
- **GIVEN** `home-b` has no token, and `home-b` is active
- **WHEN** running `hactl context verify`
- **THEN** it fails with `token_missing` and makes no request or SSH call

#### Scenario: Stops at the first failure
- **GIVEN** `home-b`'s token is rejected, and `home-b` is active
- **WHEN** running `hactl context verify`
- **THEN** it fails with `unauthorized` and makes no WebSocket or SSH call

### Requirement: Verify checks
Verify SHALL request `/api/config`, failing with `install_mismatch` when HA's `hassio` component contradicts a configured `ssh.install`, then authenticate a WebSocket. With `ssh`, it SHALL then log in (`ssh_failed`), check a `docker` container runs (`container_not_running`) and read `/config/.HA_VERSION` on the host or in the container (`config_dir_missing`). It SHALL print `{ http, websocket }` booleans, adding `ssh` when configured.

#### Scenario: All checks pass
- **GIVEN** a working `haos` context with `ssh` is active
- **WHEN** running `hactl context verify`
- **THEN** it prints `{ "http": true, "websocket": true, "ssh": true }`

#### Scenario: docker context on a HAOS host
- **GIVEN** the active context has `ssh.install` `docker` and HA reports the `hassio` component
- **WHEN** running `hactl context verify`
- **THEN** it fails with `install_mismatch`, hinting `hactl context set <name> --install haos`

### Requirement: Token from the environment
A nonempty `HACTL_TOKEN`, minus one trailing newline, SHALL override authentication and status only for the context named by `HACTL_CONTEXT`, bypassing the keychain. Empty values count as unset. Explicit `context login`, `context logout` and `context delete` SHALL manage the named stored credential, never the environment token. Returned entries still report the effective source.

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
- **WHEN** running `printf %s "$T" | hactl context login home-b --token`
- **THEN** `$T` is stored in the keychain for `home-b`, and the printed entry has `auth` `env`

#### Scenario: Deleting a context with an environment token
- **GIVEN** `HACTL_CONTEXT=home-b`, `HACTL_TOKEN` is set, and `home-b` has a stored token
- **WHEN** running `hactl context delete home-b`
- **THEN** the stored token and context are removed, the pre-deletion entry has `auth` `env` and `active` with source `env`, and the unchanged environment selection now names an undefined context

### Requirement: Child processes do not inherit the token
Processes that `hactl` starts, such as `ssh`, `security`, `secret-tool` and a downloaded binary, SHALL NOT receive `HACTL_TOKEN` in their environment.

#### Scenario: SSH
- **GIVEN** `HACTL_TOKEN` is set and the active context has `ssh`
- **WHEN** running `hactl context verify`
- **THEN** the environment of `ssh` has no `HACTL_TOKEN`

### Requirement: Context selection
Selection SHALL use the first available source, in order:

1. Non-empty `HACTL_CONTEXT`. Read neither settings file for selection.
2. `context` in the nearest `.hactl.json` searching upward from the current folder. Ignore all higher project files.
3. `context` in global `config.json`.

No flag selects a context.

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
- **WHEN** running `hactl context list --context home-b`
- **THEN** it fails with `usage_error`

### Requirement: Settings files
Both settings files SHALL accept an optional nonempty `context` name. Only `.hactl.json` SHALL also accept an optional `workspace` string as defined by sync. Validate whenever read; a missing file counts as empty. Invalid JSON, unknown keys or wrong types SHALL fail with `config_error` naming the file and problem, and other read errors with `config_error` naming the path. Neither file can change where a token is sent, how a host is reached or what runs.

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
- **WHEN** running `context set`, `context login`, `context logout` or `context use`
- **THEN** it fails with `config_error` without changing contexts, tokens or settings

#### Scenario: Workspace without a context
- **GIVEN** the nearest `.hactl.json` is `{"workspace":"ha"}`, a parent selects `home-b`, the global selection is `home-a` and there is no environment override
- **WHEN** resolving the active context
- **THEN** it is `home-a` even if `ha` does not yet exist

#### Scenario: No global workspace
- **WHEN** reading global `config.json` containing `workspace`
- **THEN** fail with `config_error` naming the file and key

### Requirement: Config folder and files
The config folder SHALL be `$XDG_CONFIG_HOME/hactl`, or `~/.config/hactl` when that is unset or empty, holding `contexts.json` and `config.json`. Contexts SHALL come only from `contexts.json`: a missing file means none, an invalid one fails with `config_error` naming the file and problem and is never rewritten. Both files SHALL be written atomically, requesting mode 0700 for a new folder and 0600 for new files. `.hactl.json` is written only by `context use --project`.

#### Scenario: XDG set
- **GIVEN** `XDG_CONFIG_HOME=/tmp/x`
- **THEN** the config folder is `/tmp/x/hactl`

#### Scenario: Invalid file
- **GIVEN** a context in `contexts.json` has an unknown field
- **WHEN** any command reads it
- **THEN** it fails with `config_error` naming the file and the field, and the file is unchanged

### Requirement: List and delete contexts
`hactl context list` SHALL print every context's entry as a JSON array in the order of `contexts.json`. `hactl context delete <name>` SHALL remove the context and its keychain token, clear the global selection if it named it, and print the entry as it was. An unknown name SHALL fail with `context_not_found` listing the defined names.

#### Scenario: Delete the selected context
- **GIVEN** `home-a` is selected globally and has a token
- **WHEN** running `hactl context delete home-a`
- **THEN** the context, its token and the global selection are gone, and the printed entry has `auth` `token`

### Requirement: Select a context
`hactl context use <name>` SHALL set `context` in global `config.json` or, with `--project`, in the current folder's `.hactl.json`, preserving its `workspace`, and print the entry. When `HACTL_CONTEXT` or, for a global choice, a `.hactl.json` overrides it here, it SHALL still succeed, print the entry without `active` and warn naming the override. An unknown name SHALL fail with `context_not_found` and write nothing. There is no `hactl context <name>` shortcut.

#### Scenario: Overridden by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** running `hactl context use home-a` in `/proj`
- **THEN** the global `context` is `home-a`, the printed entry has no `active`, and a warning names `/proj/.hactl.json`

#### Scenario: Select for a folder
- **GIVEN** no project file in `/proj`
- **WHEN** running `hactl context use home-b --project` in `/proj`
- **THEN** `/proj/.hactl.json` is `{ "context": "home-b" }` and `config.json` is unchanged

#### Scenario: Preserve a project workspace
- **GIVEN** `/proj/.hactl.json` contains `{"workspace":"./ha"}`
- **WHEN** running `hactl context use home-b --project` in `/proj`
- **THEN** it contains both `context: home-b` and the original `workspace: ./ha`, without creating a workspace or editing any parent file

### Requirement: Concurrent context changes
Concurrent hactl profile and selection writes SHALL have the effect of a serial order, including first-profile selection and clearing a deleted global choice. Project selections SHALL preserve workspace settings even across different configuration directories. Contention SHALL time out with `conflict` and recovery guidance rather than displacing a writer.

#### Scenario: Concurrent first profiles
- **WHEN** two different profiles are created concurrently on a fresh setup
- **THEN** both successful creations persist and the first saved profile is selected

#### Scenario: Selection during deletion
- **WHEN** global selection races with deletion of the selected profile
- **THEN** the deleted profile is not globally selected afterwards and a successful selection of a different existing profile is retained

### Requirement: Context entries
A context entry SHALL be `{ name, url, mode, auth, ssh?, active? }` without trailing URL slashes. `auth` reports the effective source: `env` (override), `oauth` (browser), `token` (manual), `missing` (none) or `unknown` (lookup or decoding failed). Status SHALL NOT connect, refresh, validate credentials or fail the command. Only the active entry has `active` with `source` (env, project or global) and `path` for files.

#### Scenario: Selected by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** running `hactl context list` in `/proj/sub`
- **THEN** `home-b` has `active` `{ "source": "project", "path": "/proj/.hactl.json" }` and no other entry has `active`

#### Scenario: No keychain
- **GIVEN** a machine without a keychain tool and no `HACTL_TOKEN`
- **WHEN** running `hactl context list`
- **THEN** it succeeds and every entry has `auth` `unknown`

### Requirement: Rejected token
An HTTP 401 or WebSocket `auth_invalid` SHALL fail with `unauthorized`, naming the context. Hint `hactl context login <name>` for OAuth, append `--token` for a stored manual token, or name `HACTL_TOKEN` for environment credentials. A later refusal of an otherwise accepted token remains an admin refusal. Never replay the failed operation.

#### Scenario: Revoked token
- **GIVEN** `home-b`'s manual token was revoked in HA
- **WHEN** a command sends a request to `home-b`
- **THEN** it fails with `unauthorized`, and the hint says to store a new token with `hactl context login home-b --token`

#### Scenario: Revoked environment token
- **GIVEN** `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` holds a revoked token
- **WHEN** a command sends a request to `home-b`
- **THEN** it fails with `unauthorized`, and the hint names `HACTL_TOKEN` and not `hactl context login`

#### Scenario: WebSocket token rejected
- **GIVEN** `home-b`'s manual token was revoked in HA
- **WHEN** a command reads over WebSocket
- **THEN** it fails with `unauthorized`, and the hint names `hactl context login home-b --token`

#### Scenario: Environment token rejected over WebSocket
- **GIVEN** `HACTL_CONTEXT=home-b` and `HACTL_TOKEN` holds a revoked token
- **WHEN** a command reads over WebSocket
- **THEN** it fails with `unauthorized`, and the hint names `HACTL_TOKEN`

### Requirement: Admin refusal
When HA refuses a request or subscription to a token it otherwise accepts — an HTTP 401 on a later request while `/api/config` accepts the token, or a WebSocket `unauthorized` command error — the command SHALL fail with `ha_error` saying it needs an admin user's token, not `unauthorized`.

#### Scenario: Non-admin check refusal
- **GIVEN** `GET /api/config` accepted the token and `POST /api/config/core/check_config` returns HTTP 401
- **WHEN** running `hactl check`
- **THEN** it fails with `ha_error` saying an admin token is needed, not `unauthorized`

#### Scenario: Non-admin config write refused
- **GIVEN** `GET /api/config` accepted the token and `POST /api/config/automation/config/evening_lights` returns HTTP 401
- **WHEN** running `hactl apply automation evening_lights --file auto.yaml`
- **THEN** it fails with `ha_error` saying an admin token is needed, not `unauthorized`

#### Scenario: Refused WebSocket command
- **GIVEN** HA accepted the token but answers `trace/list` with an `unauthorized` command error
- **WHEN** running `hactl traces`
- **THEN** it fails with `ha_error` saying an admin token is needed, not `unauthorized`

#### Scenario: Other admin-guarded features
- **WHEN** a log read, any `apply` write or a `watch --event` subscription outside the allowlist hits the same refusal
- **THEN** each fails with `ha_error` saying it needs an admin token

### Requirement: Unanswered requests
A request that can legitimately take a while — a service call, template render, trace, logbook or history request, or an HTTP request that opts in — SHALL fail with `timeout`, not `unreachable`, when HA accepts it but does not answer within its deadline, with a hint to narrow the request where a window or filter exists. The deadline SHALL be 10 seconds by default and 60 seconds for the configuration check.

#### Scenario: Slow check timeout
- **GIVEN** `POST /api/config/core/check_config` does not answer within 60 seconds
- **WHEN** running `hactl check`
- **THEN** it fails with `timeout`, not `unreachable`

#### Scenario: Silent render
- **GIVEN** HA accepted the token but does not answer a template
- **WHEN** running `hactl template`
- **THEN** it fails with `timeout`

#### Scenario: Slow logbook or history
- **GIVEN** HA accepted the token but does not answer a logbook or history request within 10 seconds
- **WHEN** running `hactl logbook`
- **THEN** it fails with `timeout`, not `unreachable`

### Requirement: Requests use the context's URL and token
API requests SHALL use only the normalized context URL preserving path prefixes, without following redirects. HTTP sends the bearer access token in `Authorization`. WebSockets use `ws` or `wss` at `/api/websocket`, sending the token only in the auth message before commands and subscriptions. OAuth exchanges follow Browser authorization instead. Tokens SHALL NOT appear in URLs, arguments or output.

#### Scenario: Token sent as a header
- **GIVEN** `home-b` has a stored token
- **WHEN** a command sends a request to `home-b`
- **THEN** the request goes to `home-b`'s `url` with the token in the `Authorization` header, and no child process receives the token

#### Scenario: WebSocket
- **GIVEN** `home-b` has url `https://ha.example`
- **WHEN** a command reads over WebSocket
- **THEN** it connects to `wss://ha.example/api/websocket` and sends the token only in the auth message

### Requirement: Connection failures
A DNS, connection or TLS failure, a refused redirect (hinting to configure the final URL), a connection lost while waiting, or no answer within 10 seconds SHALL fail with `unreachable` naming the URL and cause. A non-2xx HTTP status, a WebSocket `success: false`, or a body that is not what HA's API returns SHALL fail with `ha_error` naming the request and HA's status or message. A non-2xx HTTP response whose JSON body has a `message` SHALL include that message after the status.

#### Scenario: Timeout
- **GIVEN** the context's URL does not answer within 10 seconds
- **WHEN** a command sends a request
- **THEN** it fails with `unreachable`, naming the URL and the timeout

#### Scenario: Not Home Assistant
- **GIVEN** the context's URL serves a page that is not HA's API
- **WHEN** a command requests `/api/config`
- **THEN** it fails with `ha_error`, saying the response is not what HA returns

#### Scenario: Refusal with HA's message
- **GIVEN** `POST /api/config/scene/config/movie_night` returns HTTP 400 with `{"message": "Message malformed: required key not provided @ data['entities']"}`
- **WHEN** a command sends that request
- **THEN** it fails with `ha_error` naming the request, `HTTP 400` and HA's message

### Requirement: SSH access
Commands requiring SSH without a configured target SHALL fail before connecting with `ssh_not_configured` and hint how to configure HAOS or Docker. SSH SHALL use batch mode, strict host-key checking, a 10-second connect timeout and quoted remote arguments, never prompting. A connection or login failure or missing `ssh` binary SHALL fail with `ssh_failed` naming the target. For unknown or changed host keys the hint SHALL say to verify with `ssh <target>`.

#### Scenario: No SSH target
- **GIVEN** `home-c` has no `ssh`
- **WHEN** a command that needs SSH runs against `home-c`
- **THEN** it fails with `ssh_not_configured`, and the hint names `hactl context set home-c --ssh <target> --install haos`

#### Scenario: Unknown host key
- **GIVEN** the SSH target's host key is not in `known_hosts`
- **WHEN** a command makes an SSH call
- **THEN** it fails with `ssh_failed`, and the hint says to connect once with `ssh <target>` to verify the key

### Requirement: Recorder statistics failures
Statistic metadata and bucket reads SHALL follow [unanswered request deadlines](#requirement-unanswered-requests). An unsupported statistics command SHALL fail with `ha_error` and a hint to check Recorder availability. Preserve authentication, permission and transport errors. Never present failed reads as empty or partial results.

#### Scenario: Missing Recorder
- **WHEN** HA returns `unknown_command` for metadata during `get statistic`
- **THEN** fail with `ha_error`, mention Recorder on stderr and leave stdout empty

#### Scenario: Slow period query
- **WHEN** HA accepts a statistics history request but does not answer within ten seconds
- **THEN** fail with `timeout` and suggest fewer IDs or a narrower window

#### Scenario: Refused mixed search
- **WHEN** HA refuses statistic metadata after entity matches were found for an explicit mixed search
- **THEN** report the refusal without printing the entity hits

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

### Requirement: Verified login
`hactl context login <name>` SHALL open the system browser for an existing profile unless `--token` is given. Both methods SHALL verify the candidate over HTTP and WebSocket, ignoring stored and environment credentials for verification. Neither checks SSH nor changes selection. Store only after success and print the updated entry. Failed login SHALL preserve the prior credential. There SHALL be no `context token-set` alias.

#### Scenario: Sign in to an inactive profile
- **GIVEN** another profile is selected
- **WHEN** browser login succeeds for `home-b`
- **THEN** its entry reports `auth` `oauth` without `active`

#### Scenario: Rejected replacement
- **GIVEN** a working stored session and an applicable environment token
- **WHEN** `context login home-b --token` receives a rejected token
- **THEN** it fails with `unauthorized` and neither existing credential changes

#### Scenario: No browser available
- **WHEN** hactl cannot launch the browser
- **THEN** it closes the listener and suggests `hactl context login <name> --token` without starting a prompt

### Requirement: Browser authorization
Browser login SHALL use authorization code with S256 PKCE, unpredictable state and a one-use loopback callback on a dynamic port. Only HA handles passwords and MFA. Use `/auth/authorize`, `/auth/token` and `/auth/revoke` under the profile base URL, preserving its prefix. Token and revocation requests SHALL use form bodies, no API bearer header and no redirects. Do not trust alternative hosts or ports from discovery.

#### Scenario: Unrelated callback
- **WHEN** a request has the wrong host, path, method or state
- **THEN** it cannot complete login or trigger a code exchange

#### Scenario: Cancel or time out
- **WHEN** the user interrupts login or no valid response arrives within five minutes
- **THEN** the listener closes, no credential is replaced and timeout reports `timeout`

#### Scenario: Mapped port
- **GIVEN** HA advertises a different port than the saved URL
- **WHEN** signing in, refreshing or revoking
- **THEN** all requests to HA use the configured port

### Requirement: Session renewal
hactl SHALL reuse the OAuth access token while at least 60 seconds remain and otherwise refresh on demand before API use, also between the requests and reconnects of a running command, using the original client ID and the server's reported lifetime. Preserve the refresh token when none is returned. Never launch a browser implicitly, run background refreshes or let a stale refresh overwrite a replacement or logout.

#### Scenario: Concurrent operations
- **GIVEN** two processes see an expiring grant
- **WHEN** the first saves a fresh access token
- **THEN** the second uses the updated credential instead of writing stale state

#### Scenario: Login expires during a long sync
- **GIVEN** a sync push or pull that outlasts the access token
- **WHEN** it sends the next request
- **THEN** that request carries a renewed token and exported files contain neither token

#### Scenario: Renewal fails during a push
- **GIVEN** a push whose login is revoked after the first of two scripts was written
- **WHEN** the access token expires before the second
- **THEN** it fails with `unauthorized` without sending the second, keeps the first locked and does not report the second as written

#### Scenario: Renewal fails before read-back
- **WHEN** HA accepts a write but the login can no longer be renewed to verify it
- **THEN** the error says the item was accepted but not verified and sync leaves its lock entry unchanged

#### Scenario: Expired or revoked grant
- **WHEN** HA rejects the refresh grant with `invalid_grant`
- **THEN** fail with `unauthorized` and hint `hactl context login <name>` without executing the requested operation

#### Scenario: Transient failure
- **WHEN** the token endpoint is unreachable
- **THEN** report `unreachable`, preserve the saved credential and do not send the pending operation

### Requirement: Credential lifecycle
`hactl context logout <name>` SHALL revoke a saved OAuth grant before removing it, locally forget a manual token or succeed if already signed out. Print the resulting entry without changing profile or selection. `context delete` remains local. A stored OAuth grant SHALL only be used with its original normalized base URL. Replacement or deletion SHALL NOT silently leave an unrevoked OAuth session.

#### Scenario: Logout cannot confirm revocation
- **WHEN** revocation fails
- **THEN** retain the stored session for retry and explain how to revoke it in HA

#### Scenario: Manual token logout
- **GIVEN** a stored manual token and an applicable environment token
- **WHEN** logging out
- **THEN** no remote request occurs, the stored token is removed and the entry still reports `auth` `env`

#### Scenario: Changed destination
- **WHEN** a profile's normalized URL no longer matches its OAuth grant
- **THEN** never send that grant to the new destination and explain how to restore the old URL or sign in again

#### Scenario: Local deletion
- **WHEN** deleting a profile with a saved session
- **THEN** remove the local credential and warn that the session must be revoked in HA
