# Proposal

## Why

The context commands overlap and disagree about their output. `ctx describe` is one row of `ctx list` plus the token state, `ctx current` is the active row of `ctx list` plus where it was selected, and `config view` shows the same thing again because `context` is the only setting. Their output names the same context `name`, `context` or `deleted`, and shows absent values both as `null` and as missing fields. The context fields are also more than they need to be: `configDir` can be fixed at `/config` on every install, and `container` describes the install rather than SSH access. Before 1.0 is the cheapest time to make all of this small and consistent.

## What Changes

- **BREAKING** Remove `hactl ctx describe`, `hactl ctx current` and `hactl config view` (with the whole `config` command group). `hactl ctx list` answers all three.
- **BREAKING** New context shape: `{ name, url, install, ssh? }`, where `install` is `{ "type": "haos" }` or `{ "type": "docker", "container": <name> }` and `ssh` is the SSH target string. `configDir` is removed; there are no defaults.
- `ctx set` requires `--url` and `--install` on create, and `--container` for `docker`; `--ssh` stays optional, and the new `--no-ssh` removes it; `--config-dir` is removed.
- SSH checks always use `/config`: directly on `haos`, where the SSH add-on exposes the config there, and through `docker exec` inside the container on `docker`.
- One **context entry** shape for every command that prints a context: the context's fields with `url` without a trailing slash, plus `token` (`set`, `missing` or `unknown`) and `active` (`false`, or the source that selects it and, for files, the path). Absent values are left out, never `null`.
- `ctx list` prints all entries; `ctx use`, `ctx set` and `ctx token-set` print the entry after the change; `ctx delete` prints the entry as it was before deleting. `ctx verify` prints only what HA reported, `{ version, state }`, since the entry is available from `ctx list`.

Out of scope: an optional name on `ctx list`, stable exit codes per failure class, and fixed prefixes for non-error messages on standard error.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `contexts`: the new context shape and `ctx set` flags, including `--no-ssh`; `/config` and `docker exec` in the SSH checks of `ctx verify`; the context entry and each command's output; removes `ctx describe` and `ctx current`.
- `config`: removes `hactl config view`.

## Impact

- Context schema and `ctx set` flag handling; the SSH checks in `ctx verify`; the `describe`, `current` and `config view` commands and the `config` route are deleted.
- The keychain interface gains an existence check, so `ctx list` can show token state without reading each token.
- `README.md`: command table, context shape, and the Settings section's reference to `config view`.
