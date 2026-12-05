# hactl

Manage Home Assistant instances from the command line. Designed for AI agents and for
running commands directly, with machine-readable results and built-in help.

## Install

The standalone binary does not require Node.js. It is available for macOS (Apple silicon)
and Linux (x64 and arm64; requires libatomic, packaged as `libatomic1` on Debian and Ubuntu).

```bash
curl -fsSL https://raw.githubusercontent.com/houfio/hactl/main/install.sh | sh
```

The installer checks the download against the SHA-256 digest published by GitHub and installs
to `~/.local/bin` by default. Add that directory to your `PATH` if needed.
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

Create a long-lived access token in your Home Assistant profile. Use an admin user's token
if you want to read logs or check the YAML configuration. For the keychain setup below,
Linux needs a running Secret Service and `secret-tool` (`libsecret-tools` on Debian and Ubuntu).

Create a named connection profile (context), paste the token at the hidden prompt, then
select and verify the context:

```bash
hactl ctx set home --url https://ha.example.ts.net --install haos
hactl ctx token-set home
hactl ctx use home
hactl ctx verify
```

Replace the example URL with your own. For a Home Assistant Container installation, use
`--install docker --container <name>` instead of `--install haos`.
A non-empty `HACTL_CONTEXT` takes precedence over the nearest `.hactl.json`, which can override
the global choice. Use `hactl ctx list` to see the active context and how it was selected.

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
Results are JSON, except logs and string results from templates, which are plain text.

### Troubleshoot

```bash
hactl get integrations --status setup_error
hactl get repairs --severity critical
hactl diagnose
hactl check
```

`get integrations` lists config entries; `get repairs` lists issues reported by Repairs.
`diagnose` summarizes instance health, or accepts an entity ID, `--device` or `--integration`
for a targeted bundle. `check` validates YAML without applying it. To stream Core logs,
run `hactl logs --follow` and press Ctrl+C to stop.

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
