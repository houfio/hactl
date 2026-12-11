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
hactl query todo.get_items --entity todo.shopping
hactl template "{{ states('light.kitchen') }}"
hactl call light.turn_on --entity light.kitchen --dry-run
```

The example URL and entity IDs are fictional. `call --dry-run` previews targets
without calling. `query` runs only services Home Assistant marks as requiring a
response. Results print as JSON, except `logs` and string `template` results
(plain text) and `watch` (one JSON object per line). Run `hactl <command> --help`
for output fields and limits. hactl prints instance data as it is; only the
active context's own token prints as `REDACTED`, and exports written by `sync`
and `components pull` may contain credentials such as webhook IDs.

### Compare instance state and edit stored configuration

Capture a baseline with `hactl snapshot`, then compare the live instance
with `hactl diff` (`--exit-code` gives status 2 on drift). A snapshot records
selected state and registry fields, not editor configs. Review it for secrets
before sharing.

```bash
hactl snapshot --domain light --out before.json
hactl diff before.json
```

With an admin token, `hactl get automations` (or `scripts` or `scenes`) finds an
editor config ID and its hash, and `hactl apply` previews changes with `--dry-run`
and guards them with `--if-hash`. Before an update or delete, apply saves an
local backup that `hactl rollback` restores. YAML-defined configuration
cannot be edited this way. See `hactl apply --help` and `hactl rollback --help`.

With an admin token, `hactl integration` reloads or removes config entries, and
`hactl registry` manages areas, floors, labels and entity or device metadata after
a `--dry-run` preview approved with `--if-hash`. See `hactl integration --help` and
`hactl registry --help`.

### Troubleshoot

```bash
hactl overview
hactl get integrations --status setup_error
hactl get repairs --severity critical
hactl diagnose sensor.kitchen_temp
hactl check
```

`overview` summarizes instance health. `get integrations` lists config entries and
`get repairs` lists issues reported by Repairs. `diagnose` collects a targeted
bundle for an entity ID, `--device` or `--integration`. `check` validates YAML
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
details.

## Local Home Assistant for manual testing

With Node.js 26+ and a running Docker-compatible engine the `docker` CLI can
reach, such as Docker Engine or Podman, that can pull from `ghcr.io`:

```bash
npm run dev:up
```

This starts Home Assistant 2026.12.0 on a loopback port and completes onboarding.
It prints the current URL, container name, and a new long-lived admin token. It
does not write a credentials file. Use the printed URL and container name with
`hactl ctx set --install docker`, then pass the token as `HACTL_TOKEN` and the
context name as `HACTL_CONTEXT` for headless commands. Don't share the token or
run this in a terminal that publishes its output.

`npm run dev:down` removes the container and its state, invalidating its tokens.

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
