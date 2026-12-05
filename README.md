# hactl

Manage Home Assistant instances from the command line. Built to be run by people and by AI agents.

## Install

A standalone binary for macOS (Apple silicon) and Linux (x64, arm64; needs `libatomic1`). Installs to `~/.local/bin`, or to `HACTL_INSTALL_DIR`.

```bash
curl -fsSL https://raw.githubusercontent.com/houfio/hactl/main/install.sh | sh
```

Set `HACTL_VERSION` to install a specific version. To update, run `hactl upgrade`.

To check that a binary was built by this repository's release workflow, use the GitHub CLI:

```bash
gh attestation verify ~/.local/bin/hactl --repo houfio/hactl
```

With Node 26 or later, on macOS or Linux, you can install from npm instead. Update that with the same command.

```bash
npm install -g hactl@latest
```

## Usage

`hactl` reads entities, devices, areas, floors, labels, services, integrations and repairs from Home Assistant, queries and calls services, with JSON output, renders Jinja templates, and reads logs as plain text. `hactl check` validates the YAML configuration the way a restart would load it, and `hactl diagnose` bundles what a failing entity, device, integration or the instance touches. It works on contexts, one per instance, with tokens kept in the OS keychain or passed through `HACTL_TOKEN`.

```bash
hactl ctx set home --url https://ha.example.ts.net --install haos
hactl ctx token-set home
hactl ctx use home

hactl get entities --domain light
hactl get integrations --status setup_error
hactl query todo.get_items --entity todo.shopping
hactl template "{{ states('light.kitchen') }}"
hactl call light.turn_on --entity light.kitchen
hactl logs --follow

hactl check && hactl call homeassistant.reload_all --wait 0
hactl diagnose sensor.kitchen_temp
```

On a machine without a keychain — a container or CI runner — select the context and provide its token through the environment. `HACTL_TOKEN` applies only to the context `HACTL_CONTEXT` names; keep the token in the CI's secret store, since it is visible to anything that can read the process environment.

```bash
export HACTL_CONTEXT=home
export HACTL_TOKEN=<long-lived access token>

hactl get entities --domain light
```

Everything else is in the CLI: start with `hactl --help`, and add `--help` to any command.
