# hactl

Manage Home Assistant instances from the command line. Read state and configuration,
run services, and troubleshoot with built-in help and JSON output for most commands.

## Install

The standalone binary does not require Node.js. It is available for macOS (Apple silicon)
and Linux (x64 and arm64; requires libatomic, packaged as `libatomic1` on Debian and Ubuntu).

```bash
curl -fsSL https://raw.githubusercontent.com/houfio/hactl/main/install.sh | sh
```

The installer checks the download against the SHA-256 digest published by GitHub and installs
to `~/.local/bin` by default. You need write access to the installation directory.
Add that directory to your `PATH` if needed.
Set `HACTL_INSTALL_DIR` on the `sh` side of the pipe to install elsewhere, or set
`HACTL_VERSION` there to install a specific release (for example, `| HACTL_VERSION=0.9.0 sh`).
To update the standalone binary, run `hactl upgrade`.

To check that a binary was built by this repository's release workflow, use the GitHub CLI:

```bash
gh attestation verify ~/.local/bin/hactl --repo houfio/hactl
```

On macOS or Linux with Node.js 26 or later, you can install from npm instead. Use the
same npm command to update it; `hactl upgrade` only updates standalone release binaries.

```bash
npm install -g hactl@latest
```

## Quick start

Create a long-lived access token in your Home Assistant profile. Use a token from a Home
Assistant administrator to read logs or traces, check the YAML configuration, manage
stored editor configs, reload or remove integrations, change registry metadata or stream
restricted events. For the keychain setup below, Linux needs a running Secret
Service and `secret-tool` (`libsecret-tools` on Debian and Ubuntu).

Create a context (a named Home Assistant connection profile), paste the token at the
hidden prompt, then select and verify the context:

```bash
hactl ctx set home --url https://ha.example.com --install haos
hactl ctx token-set home
hactl ctx use home
hactl ctx verify
```

Replace the example URL with your own. For a Home Assistant Container installation, use
`--install docker --container <name>` instead of `--install haos`.
The active context is the profile selected for the command. A non-empty
`HACTL_CONTEXT` takes precedence over the nearest `.hactl.json`, which can override the
global choice. Use `hactl ctx list` to see the active context and how it was selected,
or `hactl ctx --help` for the full selection rules.

`ctx verify` checks the HTTP connection and install type, WebSocket authentication, and SSH
if configured. Use `overview` for the instance's version, state, and resource counts.
Use `search` to find resource IDs and pass an ID to `related` to see its relationships.

```bash
hactl overview
hactl search kitchen --type entity
hactl related entity light.kitchen
hactl get entities --domain light --limit 5
hactl query todo.get_items --entity todo.shopping
hactl template "{{ states('light.kitchen') }}"
hactl call light.turn_on --entity light.kitchen --dry-run
```

Replace the example entity IDs with ones from your instance. `call --dry-run` previews
targets without running the service. `query` runs only services that Home Assistant marks
as requiring a response; whether a service makes changes depends on its integration.
Command results are JSON, except logs and string results from templates, which are
plain text. `hactl watch` streams one JSON object per line (NDJSON). For output
fields and limits, run the relevant help, such as
`hactl call --help` or `hactl get entities --help`.

### Compare instance state and edit stored configuration

Capture a redacted baseline with `hactl snapshot`, then use `hactl diff` to compare
it with the live instance. Use `--exit-code` if a script should receive status 2
on drift. A snapshot records selected state and registry fields, not editor
configs; review it for secrets before sharing.

```bash
hactl snapshot --domain light --out before.json
hactl diff before.json
```

With an admin token, use `hactl get automations` (or `hactl get scripts` or
`hactl get scenes`) to find an editor config ID and its hash. With `hactl apply`,
preview a JSON config change with `--dry-run` and guard it with `--if-hash`.
See `hactl apply --help` for usage. Apply saves an unredacted local backup before an update
or delete; see `hactl rollback --help` to restore it. Apply and rollback do not edit
YAML-defined configuration. See `hactl snapshot --help` and `hactl diff --help` for scope,
file and output details.

With an admin token, `hactl integration` reloads or removes config entries and
`hactl registry` creates, updates or deletes areas, floors and labels or updates entity
and device metadata after a `--dry-run` preview and `--if-hash <sha256>`. See
`hactl integration --help` and `hactl registry --help` for usage.

### Troubleshoot

```bash
hactl overview
hactl get integrations --status setup_error
hactl get repairs --severity critical
hactl diagnose sensor.kitchen_temp
hactl check
```

`overview` summarizes instance health; `get integrations` lists config entries;
`get repairs` lists issues reported by Repairs. `diagnose` collects a targeted bundle
for an entity ID, `--device` or `--integration`. `check` validates YAML without
applying it and needs the `config` integration and an admin token. To stream Core logs with an admin token,
run `hactl logs --follow` and press Ctrl+C to stop.

To look back at what happened, `logbook` prints the logbook over a `--since`/`--until`
window with `--entity`, `--device`, `--context` and `--limit` filters; `history` reads recorded
state changes of entities, covering the continuous sensors the logbook omits; and
`traces` lists and reads stored automation and script runs (`last`, `--summary`,
`--context`), which needs an admin token.
Use `logbook --entity`, not `--device`, to filter by state changes of a device's entities.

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

Create the context with `hactl ctx set` first. Instead of `ctx token-set` and `ctx use`,
provide the context name and token through the environment. A non-empty `HACTL_TOKEN`
applies only to the context named by `HACTL_CONTEXT` and bypasses the keychain for that
context. In CI, inject the token from the secret store rather than putting it in a script;
anything that can read the process environment can read the token.

```bash
export HACTL_CONTEXT=home
export HACTL_TOKEN="$HA_TOKEN" # HA_TOKEN is supplied by the secret store.

hactl get entities --domain light
```

Start with `hactl --help`, or add `--help` to any command or command group for details.

## Local Home Assistant for manual testing

With Node.js 26+ and a running local Docker Engine that can pull from `ghcr.io`:

```bash
npm run dev:up
```

This starts Home Assistant 2026.12.0 on a loopback port and completes onboarding.
It prints the current URL, container name, and a new long-lived admin token; it does
not write a credentials file. Use the printed URL and container name with
`hactl ctx set --install docker`, then pass the token as `HACTL_TOKEN` and the
context name as `HACTL_CONTEXT` for headless commands. Don't share the token or
run this in a terminal that publishes its output.

`npm run dev:down` removes the container and its state, invalidating its tokens.

To exercise hactl's SSH features against the local instance, pass a public key:

```bash
npm run dev:up -- --ssh ~/.ssh/id_ed25519.pub
```

This adds an SSH sidecar container with a `docker` CLI that can reach the engine
socket, so the `ssh` route works exactly like `docker exec` on a remote Docker
host. It prints `HA_SSH` — the target to pass to `hactl ctx set --ssh` — and
`HA_SSH_KNOWN_HOST`, a line to append to `~/.ssh/known_hosts` yourself (hactl
requires strict host-key checking, and the script never touches your SSH files).
`npm run dev:down` removes the sidecar too.
