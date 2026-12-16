# hactl

Manage Home Assistant instances from the command line. Read state and configuration,
run services, and troubleshoot with built-in help and JSON output for most commands.

## Install

The standalone binary does not require Node.js. Releases cover macOS (Apple silicon)
and Linux (x64 and arm64). On Linux it needs libatomic (`libatomic1` on Debian and
Ubuntu).

```bash
curl -fsSL https://raw.githubusercontent.com/houfio/hactl/main/install.sh | sh
```

The installer verifies the download against the SHA-256 digest published by GitHub
and installs to `~/.local/bin`. Add that directory to `PATH` if needed. Set
`HACTL_INSTALL_DIR` on the `sh` side of the pipe to install elsewhere, or
`HACTL_VERSION` to pin a release (for example, `| HACTL_VERSION=0.9.0 sh`). To update
the standalone binary, run `hactl upgrade`.

To check that a binary was built by this repository's release workflow, use the
GitHub CLI:

```bash
gh attestation verify ~/.local/bin/hactl --repo houfio/hactl
```

Or install from npm with Node.js 26 or later. Update it with the same command,
since `hactl upgrade` only updates standalone release binaries.

```bash
npm install -g hactl@latest
```

## Quick start

Create a long-lived access token in your Home Assistant profile. Some commands need
an administrator's token: reading logs or traces, checking the YAML configuration,
managing editor configs, reloading or removing integrations, changing registry
metadata, or streaming restricted events. For the keychain setup below, Linux needs
a running Secret Service and `secret-tool` (`libsecret-tools` on Debian and Ubuntu).

Create a context (a named Home Assistant connection profile), paste the token at the
hidden prompt, then select and verify it:

```bash
hactl ctx set home --url https://ha.example.com --install haos
hactl ctx token-set home
hactl ctx use home
hactl ctx verify
```

For a Home Assistant Container installation, use `--install docker --container <name>`
instead of `--install haos`. The active context is the profile selected for the
command: a non-empty `HACTL_CONTEXT`, then the nearest `.hactl.json`, then the global
choice. `hactl ctx list` shows the active context and its source. See
`hactl ctx --help` for the full selection rules.

`ctx verify` checks the HTTP connection and install type, WebSocket authentication,
and SSH if configured. Use `overview` for the instance's version, state, and resource
counts. Use `search` to find resource IDs and pass an ID to `related` to see its
relationships.

```bash
hactl overview
hactl search kitchen --type entity
hactl related entity light.kitchen
hactl get entities --domain light --limit 5
hactl call todo.get_items --entity todo.shopping
hactl template "{{ states('light.kitchen') }}"
hactl call light.turn_on --entity light.kitchen --dry-run
```

The example URL and entity IDs are fictional. `call --dry-run` previews targets
without calling. `call` also runs services Home Assistant marks as requiring a
response and prints their data. Results print as JSON, except `logs` and string
`template` results (plain text) and `watch` (one JSON object per line). Run
`hactl <command> --help` for output fields and limits. hactl prints instance
data as it is; only the active context's own token prints as `REDACTED`, and
exports written by `sync` may contain credentials such as webhook IDs.

### Edit stored configuration

`apply --file` and `sync push` replace user-managed configuration.
Omitted optional fields reset. A name-only edit can
remove labels, clear an area assignment or re-enable a user-disabled entity.
Areas, floors and labels require `name` even on update. HA-owned restrictions,
inherited areas and original names are not user overrides.

For any file-based kind, export editable JSON without creating a workspace:

```bash
hactl get entities light.desk --config > desk.json
# Edit desk.json, then review every change.
hactl apply entity light.desk --file desk.json --dry-run
hactl apply entity light.desk --file desk.json --if-hash "$PREVIEW_HASH"
```

Use a new output path and set `PREVIEW_HASH` to the hash from the preview.
Include every setting you want to keep. Check for sensitive values before sharing.

With an admin token, `hactl get automations` (or `scripts` or `scenes`) finds an
editor config ID and its hash, and `hactl apply` previews changes with `--dry-run`
and guards them with `--if-hash`. Before writing, `apply` has Home Assistant
validate an automation's triggers, conditions and actions, or a script's
sequence: the dry run lists what HA rejects as `errors`, and a real write fails
with `config_invalid`. YAML-defined configuration cannot be edited this
way, and hactl keeps no backups: keep files in Git. See `hactl apply --help`.

`hactl apply` also manages helpers, dashboards, areas, floors, labels and entity
or device metadata, deletes integration entries, and mirrors custom components
over SSH. Reloading an integration is `hactl call homeassistant.reload_config_entry`.

`hactl get --help` and `hactl apply --help` list what each kind supports.
For a file example and a safe preview, run `hactl apply automation --help`
or substitute another writable kind, such as `entity` or `component`.

### Sync a workspace

`hactl sync` keeps a folder of config files in Git and Home Assistant in step.
It never runs Git. Check the selected context before syncing.

```bash
hactl sync pull automation evening --dry-run
hactl sync pull automation evening
hactl sync status
hactl sync pull --dry-run
hactl sync push --dry-run
```

`sync status [<kind> [<id>]]` compares workspace files, the version 1 lock and
live HA. It lists differences, not proposed operations or unrelated HA items.
Use `--all` to include clean items. Pull previews show local effects, including
header changes and skips. Push previews show HA writes, not lock-only changes.

`sync pull <kind> <id>` writes the live item to `automations/<id>.yaml`,
`scripts/<id>.yaml`, `scenes/<id>.yaml`, `helpers/<domain>.<id>.yaml`,
`dashboards/<url-path>.yaml` or `custom_components/<domain>/`, and to
`floors/`, `labels/`, `areas/`, `devices/` or `entities/` for the registry,
and records the hash of its file form in `hactl-lock.json`; `sync pull`
refreshes every locked ID, leaves files that already match untouched and lists
files with local edits in `skipped`. `sync push` applies the workspace back:
new files create missing items or adopt identical ones, locked files update, and locked
IDs without a file are deleted — except entities and devices, which sync never
creates or deletes. An unlocked file that differs from an existing item blocks
the push. Review the whole
`hactl sync push --dry-run` before considering `--force`: it accepts all known
content conflicts in that batch, not just the takeover.

To stop managing an item without changing HA, preview `hactl sync forget
automation evening --dry-run`, then omit `--dry-run`. This removes the file
or tree and lock entry offline. To keep a copy, move it outside the managed
folders first, then forget before pushing. Comments, formatting and ignored
component files aren't protected by canonical hashes.

Registry files (areas, floors, labels, devices and entities) describe the
whole record: a field the file omits is cleared on push. An entity file sets
the entity's metadata — `entityId` is refused because renames happen in Home
Assistant or with `hactl apply entity` — and pull follows an entity renamed
in Home Assistant by its registry id, moving the file and lock entry to the
new id.

The lock hashes guard both directions — push refuses with `conflict` when an
item changed or vanished in Home Assistant since its hash was recorded, and a
targeted pull refuses to replace a locally edited file. Move the edited item
outside the workspace, retry the pull and compare the two versions. Committing
alone does not change the lock hash. A forced pull can discard local edits;
it cannot resolve an occupied rename destination. See `hactl sync pull entity --help`.
`sync push --dry-run` marks conflicts. Before its first
write, push also has Home Assistant validate automation and script configs:
the problems show as `errors` in the preview and stop the push with
`config_invalid`. See `hactl sync --help`.

Previews reserve nothing. Writers exclude each other in one workspace and
checkpoint progress, but HA and disk changes are not one transaction. After
an interruption, confirm the writer stopped before removing a stale
`.hactl-sync.guard`. Inspect partial changes and uncertain writes in HA, run
`hactl sync status`, then preview again before retrying.

### Troubleshoot

```bash
hactl overview
hactl get integrations --status setup_error
hactl get repairs --severity critical
hactl check
```

`overview` summarizes instance health. `get integrations` lists config entries and
`get repairs` lists issues reported by Repairs. `check` validates YAML
without applying it and needs the `config` integration and an admin token. To
stream Core logs with an admin token, run `hactl logs --follow` and press Ctrl+C to
stop.

To look back at what happened, `logbook` prints entries over a `--since`/`--until`
window with `--entity`, `--device`, `--context` and `--limit` filters. `history`
reads recorded state changes, covering the continuous sensors the logbook omits.
`traces` reads stored automation and script runs and needs an admin token. Use
`logbook --entity`, not `--device`, to filter by state changes of a device's
entities.

```bash
hactl logbook --since 2h --entity light.kitchen
hactl history sensor.kitchen_temp --attributes
hactl traces automation.evening_lights last
```

To see changes as they happen, use `hactl watch`. Run it with a target filter or
a bound, or press Ctrl+C to stop an unbounded stream.

```bash
hactl watch --entity light.kitchen --count 3
```

See `hactl history --help`, `hactl logbook --help`, `hactl traces --help` and
`hactl watch --help` for time windows, filters and output fields.

### Headless runs

Create the context with `hactl ctx set` first. Instead of `ctx token-set` and
`ctx use`, provide the context name and token through the environment. A non-empty
`HACTL_TOKEN` applies only to the context named by `HACTL_CONTEXT` and bypasses the
keychain for that context. In CI, inject the token from the secret store rather than
putting it in a script. Anything that can read the process environment can read the
token.

```bash
export HACTL_CONTEXT=home
export HACTL_TOKEN="$HA_TOKEN" # HA_TOKEN is supplied by the secret store.

hactl get entities --domain light
```

Start with `hactl --help`, or add `--help` to any command or command group for
details. `hactl --help-all` includes the complete error reference.

## Local Home Assistant for manual testing

With Node.js 26+ and a running Docker-compatible engine the `docker` CLI can
reach, such as Docker Engine or Podman, that can pull from `ghcr.io`:

```bash
npm run dev:up
```

This starts Home Assistant 2026.12.2 on a loopback port and completes onboarding.
It creates or updates the `local` context for this container, reuses a
working token, stores a replacement in the OS keychain if missing or rejected,
and verifies HTTP and WebSocket access. It neither prints the token nor selects
the context. Use `HACTL_CONTEXT=local` with `HACTL_TOKEN` unset. New fixtures
load Energy, diagnostics and the storage helper integrations; existing
containers keep their configuration.

`npm run dev:down` removes the container and its state, invalidating its tokens.
The next `npm run dev:up` refreshes the URL and token automatically.

To exercise hactl's SSH features against the local instance, pass a public key:

```bash
npm run dev:up -- --ssh ~/.ssh/id_ed25519.pub
```

This adds an SSH sidecar container with a `docker` CLI that can reach the engine
socket, so the `ssh` route works exactly like `docker exec` on a remote host. It
also prints `HA_SSH`, the target to pass to `hactl ctx set --ssh`, and
`HA_SSH_KNOWN_HOST`, a line to append to `~/.ssh/known_hosts` yourself (hactl
requires strict host-key checking and the script never touches your SSH files).
`npm run dev:down` removes the sidecar too.
