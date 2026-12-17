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
hactl context set home --url https://ha.example.com --install haos
hactl context token-set home
hactl context use home
hactl context verify
hactl overview
```

For Home Assistant Container, use `--install docker --container homeassistant`
with your container name. Tokens go in the OS keychain. Linux needs a running
Secret Service and `secret-tool`. See `hactl context --help` for multiple instances and SSH.

## Try it

Find a light, then replace `light.kitchen` with its ID to preview a service
call without turning it on:

```sh
hactl get entity --domain light --limit 5
hactl call light.turn_on --entity light.kitchen --dry-run
```

For configuration changes, **export first**. `apply` and `sync push` replace
managed settings, so omitted fields reset. Review the `--dry-run` preview
before writing.

## Find the right command

| I want to...                     | Start here              |
| -------------------------------- | ----------------------- |
| Understand my installation       | `hactl overview --help` |
| Find resources and configuration | `hactl search --help`   |
| List and inspect resources       | `hactl get --help`      |
| Investigate dependencies         | `hactl related --help`  |
| Explore history and statistics   | `hactl history --help`  |
| Validate deployed configuration  | `hactl check --help`    |
| Preview configuration changes    | `hactl apply --help`    |
| Manage configuration in Git      | `hactl sync --help`     |

## Scripts and agents

For headless runs, set `HACTL_CONTEXT` to a saved connection and inject
`HACTL_TOKEN` from your secret store. Check `hactl context list` before writing.

Most commands print JSON. Check the exit status and read errors from stderr.
See `hactl --errors` for the error reference. Only the active token is
redacted, so review exports before sharing or committing them.

[Run a local Home Assistant for development](scripts/README.md)
