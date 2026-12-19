# Spec Delta

## ADDED Requirements

### Requirement: Verified login
`hactl context login <name>` SHALL open the system browser for an existing profile unless `--token` is given. Both methods SHALL verify the candidate over HTTP and WebSocket, ignoring stored and environment credentials for verification. Neither checks SSH nor changes selection. Store only after success and print the updated entry. Failed login SHALL preserve the prior credential. There SHALL be no `context token-set` alias.

#### Scenario: Sign in to an inactive profile
- **GIVEN** another profile is selected
- **WHEN** browser login succeeds for `home-b`
- **THEN** its entry reports `auth` `oauth` and `token` `set` without `active`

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
hactl SHALL reuse the OAuth access token while at least 60 seconds remain and otherwise refresh on demand before API use, using the original client ID and the server's reported lifetime. Preserve the refresh token when none is returned. Never launch a browser implicitly, run background refreshes or let a stale refresh overwrite a replacement or logout.

#### Scenario: Concurrent operations
- **GIVEN** two processes see an expiring grant
- **WHEN** the first saves a fresh access token
- **THEN** the second uses the updated credential instead of writing stale state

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
- **THEN** no remote request occurs, the stored token is removed and the entry still reports `token` `env`

#### Scenario: Changed destination
- **WHEN** a profile's normalized URL no longer matches its OAuth grant
- **THEN** never send that grant to the new destination and explain how to restore the old URL or sign in again

#### Scenario: Local deletion
- **WHEN** deleting a profile with a saved session
- **THEN** remove the local credential and warn that the session must be revoked in HA

## MODIFIED Requirements

### Requirement: Store a token
`hactl context login <name> --token` SHALL read a long-lived token from a hidden terminal prompt or stdin and use the verified login procedure. On macOS use service `hactl`, account `<name>`; reject characters outside ASCII letters, digits, `.`, `_` and `-` with `usage_error`. Linux uses `service=hactl` and `context=<name>`. Only macOS and Linux support storage.

#### Scenario: From standard input
- **WHEN** running `printf %s "$T" | hactl context login home-b --token`
- **THEN** the verified token is stored for `home-b`, and the printed entry has `token` `set`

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
- **THEN** `$T` is stored in the keychain for `home-b`, and the printed entry has `token` `env`

#### Scenario: Deleting a context with an environment token
- **GIVEN** `HACTL_CONTEXT=home-b`, `HACTL_TOKEN` is set, and `home-b` has a stored token
- **WHEN** running `hactl context delete home-b`
- **THEN** the stored token and context are removed, the pre-deletion entry has `token` `env` and `active` with source `env`, and the unchanged environment selection now names an undefined context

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

### Requirement: Context entries
A context entry SHALL be `{ name, url, mode, ssh, token, auth, active }`, omitting absent values and trailing URL slashes. `token` is `env`, `set`, `missing` or `unknown` on lookup failure. `auth` is `oauth` for browser sessions, `token` for manual or environment tokens, absent if missing or unknown. Status SHALL NOT connect, refresh or fail the command. Only the active entry has `active` with `source` (env, project or global) and `path` for files.

#### Scenario: Selected by a project file
- **GIVEN** `/proj/.hactl.json` selects `home-b`
- **WHEN** running `hactl context list` in `/proj/sub`
- **THEN** `home-b` has `active` `{ "source": "project", "path": "/proj/.hactl.json" }` and no other entry has `active`

#### Scenario: No keychain
- **GIVEN** a machine without a keychain tool and no `HACTL_TOKEN`
- **WHEN** running `hactl context list`
- **THEN** it succeeds and every entry has `token` `unknown`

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
