# hactl

A Home Assistant CLI for people and coding agents. Find entities, inspect what
happened, preview a service call, or manage configuration in Git.

**Start with `hactl --help`.** Add `--help` to any command for examples,
permissions, output fields and side effects.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/houfio/hactl/main/install.sh | sh
```

The standalone binary installs to `~/.local/bin` on macOS (Apple silicon) and
Linux (x64 or arm64, requires `libatomic`). Update it with `hactl upgrade`.
With Node.js 26+, you can instead install or update with `npm install -g hactl@latest`.

## Connect

Create a long-lived access token in your Home Assistant profile. Give the
connection a name, replace the example URL and paste the token when prompted:

```sh
hactl ctx set home --url https://ha.example.com --install haos
hactl ctx token-set home
hactl ctx use home
hactl ctx verify
hactl overview
```

For Home Assistant Container, use `--install docker --container homeassistant`
with your container name. Tokens go in the OS keychain. Linux needs a running
Secret Service and `secret-tool`. See `hactl ctx --help` for multiple instances and SSH.

## Try it

Find a light, use its ID to see what depends on it, then preview a service
call without turning it on:

```sh
hactl get entity --domain light --limit 5
hactl related entity light.kitchen
hactl call light.turn_on --entity light.kitchen --dry-run
```

Use the same singular kind and ID from a search hit with `get`. To find where
an ID occurs in stored configuration, distinguish text (including templates)
from literal dependencies:

```sh
hactl search light.kitchen --config
hactl related entity light.kitchen --references
hactl check --references --strict
```

These scans cover stored editor items and named storage dashboards, not
YAML-only definitions. Use `sync status --unmanaged` in an existing workspace
directory to find live pull candidates without adopting them.

For configuration changes, **export first**. `apply` and `sync push` replace
managed settings, so omitted fields reset. Use an admin token for writes.

```sh
hactl get entity light.kitchen --config > kitchen.json
# Edit kitchen.json, then inspect the proposed changes.
hactl apply entity light.kitchen --file kitchen.json --dry-run
```

Preview removal with `hactl delete automation evening --dry-run`. To stop tracking
an item without removing it from Home Assistant, see `hactl sync forget --help`.

## Find the right command

| I want to...                            | Start here                  |
| --------------------------------------- | --------------------------- |
| Find a resource by name                 | `hactl search --help`       |
| Find helpers and see what owns them     | `hactl get helper --help`   |
| Understand an automation run            | `hactl traces --help`       |
| See which resources I can edit          | `hactl apply --help`        |
| Configure the built-in Energy dashboard | `hactl apply energy --help` |
| Track configuration files in Git        | `hactl sync --help`         |

## Recorder statistics

Use `history` without a period for raw state changes. For longer windows,
find statistic IDs (including external meters) and request HA's own buckets:

```sh
hactl get statistic --unit kWh
hactl search solar --kind statistic
hactl history sensor.temperature --period day --since 30d --metric min --metric max
hactl history meter:import --period month --since 365d --metric change
```

`change` measures consumption during a period, unlike the cumulative `sum`.
HA aligns calendar periods in its timezone. Check the returned UTC boundaries
and note that the current period may still be incomplete.

## YAML packages

With SSH, enable packages once. Review any existing files in `packages/` first.
Only `init packages` can add the include to `configuration.yaml`. It backs up
the original before editing. Deployment manages source files, not generated entities.

```sh
hactl init packages --dry-run
hactl init packages
hactl check --strict
```

For an existing package:

```sh
hactl get package heating --source > heating.yaml
# Edit heating.yaml, then preview before writing.
hactl apply package heating --file heating.yaml --dry-run
hactl apply package heating --file heating.yaml
hactl check --strict
```

Verification covers file bytes, not runtime setup. If the check fails, restore
known-good source and check again. Run `hactl restart` separately after a clean
check. For Git, `hactl sync pull package heating` preserves comments and HA tags.

## Scripts and agents

Use `hactl --help-all` for the error reference. For headless
runs, set `HACTL_CONTEXT` to a saved connection and inject `HACTL_TOKEN` from
your secret store. Check `hactl ctx list` before writing.

Most commands print JSON. `watch` streams one JSON object per line; logs and
string template results are plain text, and `get package --source` prints YAML.
Check the exit status and read errors
from stderr. Only the active token is redacted, so review exports before
sharing or committing them.

[Run a local Home Assistant for development](scripts/README.md)
