# hactl

**Home Assistant from your terminal.**

Find out what turned on a light, trace the automations that use it, and review
configuration changes in Git without giving up the Home Assistant UI.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/houfio/hactl/main/install.sh | sh
```

The standalone binary installs to `~/.local/bin` on macOS (Apple silicon) and
Linux (x64 or arm64, requires `libatomic`). Update it with `hactl upgrade`.
With Node.js 26+, you can instead install or update with `npm install -g hactl@latest`.

## Connect

Replace the URL below and sign in through Home Assistant in your browser:

```sh
hactl context set home --url https://ha.example.com --mode read-only
hactl context login home
hactl overview
```

For manual login, use `hactl context login home --token` with a long-lived token.
The first profile becomes your global choice. Credentials go in the OS keychain.
Linux needs a running Secret Service and `secret-tool`. See `hactl context --help`
for multiple instances, SSH and updating older profiles.

## Investigate a light

Find a light, then use its ID to see recent activity and what references it:

```sh
hactl search kitchen --kind entity
hactl logbook --entity light.kitchen
hactl related entity light.kitchen --references
```

## Review an automation in Git

In a Git repository, pull one UI-managed automation using its `id` in place
of `evening`. This requires an admin token.
Review the exported files for secrets before committing the original version.

```sh
hactl get automation
hactl sync pull automation evening
```

The first pull also creates `.hactl.json`, which ties these files to this context.
Commit it too.

Edit `automations/evening.yaml`, then compare your edit with the original
and preview what would change on the active instance:

```sh
git diff -- automations/evening.yaml
hactl sync push automation evening --dry-run
```

Check `hactl context list` before writing. To deploy, explicitly enable writes
with `hactl context set home --mode read-write` and repeat the push without
`--dry-run`. A push replaces
managed settings, so omitted fields reset. If someone edited the same
automation in Home Assistant, hactl reports the conflict instead of overwriting it.

## Coding agents

An agent with terminal access can start with the same CLI. Try asking:

> Use `hactl --help` to investigate why the kitchen light came on last night.
> Show me the evidence without changing anything.

Add `--help` to any command for examples, permissions, output and side effects.
Most commands print JSON. See `hactl --help` for headless setup and `hactl --errors`
for recovery steps.

[Run a local Home Assistant for development](scripts/ha/README.md)
