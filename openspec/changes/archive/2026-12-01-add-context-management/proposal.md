# Proposal

## Why

`hactl` has to talk to more than one Home Assistant instance. Keeping each instance's URL and long-lived admin token in a `.env` file in a working folder puts the token in a plain file, and gives no clean way to switch instances. Context management is the foundation every other command builds on, so it comes first. Agents will run `hactl` most of the time, so the design must keep the token out of their reach and give them clear next steps when something is missing.

## What Changes

- Named **contexts**: each one describes one HA instance (URL, install type, SSH target, config folder, container). They live in a global `contexts.json`.
- **Tokens** live in the OS keychain, one per context, stored and read through the system tools (`security` on macOS, `secret-tool` on Linux). There is no file fallback. Tokens are only read from standard input or a hidden prompt, never from a flag, and are never printed.
- A layered **settings** file, `config.json`, holds settings that are safe for any folder to override, starting with the selected `context`. A project file, `.hactl.json`, uses the same schema and is found by searching upward from the current folder. Settings resolve as: flag, `HACTL_*` variable, nearest `.hactl.json`, global `config.json`, built-in default.
- A trust rule decides which file a setting belongs in: only settings that are safe for an untrusted folder to set go in `config.json`. Anything that could redirect the token or run something belongs in `contexts.json`, which a project can never override.
- Commands: `hactl ctx list|use|current|describe|set|delete|token-set` (`hactl ctx` alone shows their help), `hactl config view`, and a `--context` flag on every command that resolves a context. Switching is always explicit (`ctx use <name>`), so any context name works, including one that matches a subcommand.
- Every error from these commands has a stable code and says what to do next, so an agent knows when to ask the user (for example, to store a token).

Out of scope: defining a context through environment variables alone (no config files), and Windows.

## Capabilities

### New Capabilities

- `contexts`: defining, selecting and deleting named HA instances, and storing each one's token in the OS keychain.
- `config`: layered settings from flags, environment, a project `.hactl.json` and the global `config.json`, the trust rule for what may be layered, and `hactl config view`.

### Modified Capabilities

None.

## Impact

- New source areas: context and settings loading, a keychain layer that calls `security` or `secret-tool`, and the `ctx` and `config` commands.
- Two runtime dependencies, both without dependencies of their own: arktype (schemas) and `@stricli/core` (command parsing). Everything else uses JSON and child processes.
- Files on the user's machine: `~/.config/hactl/contexts.json` and `~/.config/hactl/config.json` (`$XDG_CONFIG_HOME` honored), plus keychain entries under the service `hactl`.
- Later changes (HA transports, commands) take the resolved context as input.
