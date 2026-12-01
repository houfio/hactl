# Proposal

## Why

`hactl` can define and select contexts, but nothing checks that a context works. Many of its settings are never tested before use: on `haos`, `ssh` is a default guess (`root@<host of url>`) that cannot be turned off, and a wrong `--install`, `--config-dir` or `--container` goes unnoticed until a later command fails partway through. This is also the first command that reaches Home Assistant, so it introduces the HTTP and SSH transports, and the stable error codes for failing to reach HA, that every later command will reuse.

## What Changes

- New command `hactl ctx verify [name]`: checks one context's full setup, the active one by default. It runs the HTTP checks and then the SSH checks, and stops at the first failure with a stable error code and a next step. On success it prints the verified setup as JSON: context, URL, install type, HA version and state, SSH target, config folder, and container on `docker`.
- HTTP checks: the URL is reachable, the token is accepted, `/api/config` answers, and the install type matches what HA reports.
- **BREAKING** `ssh` becomes optional on both install types and loses its `haos` default (`root@<host of url>`). A context without `ssh` has no SSH access: verify skips the SSH checks, and commands that need SSH fail with `ssh_not_configured`. Existing `haos` contexts that relied on the default must set `--ssh` explicitly.
- SSH checks, when the context has `ssh`: a non-interactive login works, on `docker` the container is running, and the config folder contains a readable `.HA_VERSION`.
- New stable error codes for reaching HA: `unreachable`, `unauthorized`, `ha_error`, `ssh_not_configured` and `ssh_failed`, plus `install_mismatch`, `container_not_running` and `config_dir_missing` for setup checks.
- The token is sent only in an HTTP header from inside the process, never through a child process argument.

Out of scope: removing `ssh` from an existing context (delete and recreate it instead), configurable timeouts, a `status` command for the instance's own health, Home Assistant Supervised installs, and proving that the SSH side and the HTTP side reach the same instance.

## Capabilities

### New Capabilities

- `connections`: how `hactl` reaches a context's HA instance over HTTP and SSH: authentication, timeouts, non-interactive SSH, and the error codes for failing to connect.

### Modified Capabilities

- `contexts`: `ssh` becomes optional with no default; adds `hactl ctx verify`, and adds its error codes to the list of stable codes.

## Impact

- New source areas: an HTTP client for the HA REST API, an SSH runner, and the `ctx verify` command.
- The injected command context gains `fetch` and an SSH runner, so tests can fake both.
- Resolving a named context together with its token, next to the existing active-context resolution.
- `README.md`: the `ctx verify` row, the new error codes, and the `ssh` defaults.
- No new dependencies: Node's built-in `fetch` and the system `ssh` binary.
