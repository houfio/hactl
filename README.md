# hactl

Manage Home Assistant instances from the command line. Built to be run by people and by AI agents.

## Install

macOS (Apple silicon) and Linux (x64, arm64; needs `libatomic1`). Installs to `~/.local/bin`, or to `HACTL_INSTALL_DIR`.

```bash
curl -fsSL https://raw.githubusercontent.com/houfio/hactl/main/install.sh | sh
```

Set `HACTL_VERSION` to install a specific version. To update, run `hactl upgrade`, or `hactl upgrade 0.2.0` for a specific version. Both check the download against the digest GitHub publishes for it.

To check that a binary was built by this repository's release workflow, use the GitHub CLI:

```bash
gh attestation verify ~/.local/bin/hactl --repo houfio/hactl
```

## Contexts

A context is one Home Assistant instance: its URL, install type, and optionally the SSH target of its host. Every command that talks to Home Assistant uses the active context.

```bash
# Create a context (does not switch to it)
hactl ctx set home --url https://ha.example.ts.net --install docker --container homeassistant --ssh lex@server

# Store its token (read from a hidden prompt, or from standard input)
hactl ctx token-set home

# Select it
hactl ctx use home
```

| Command                                                                                  | What it does                                                                                                  |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `hactl ctx`                                                                              | Show help for the `ctx` commands                                                                              |
| `hactl ctx list`                                                                         | List all contexts, with their token state and which one is active and why                                     |
| `hactl ctx use <name> [--project]`                                                       | Select a context globally, or with `--project` for the current folder                                         |
| `hactl ctx set <name> [--url] [--install haos\|docker] [--container] [--ssh] [--no-ssh]` | Create a context, or update the given fields                                                                  |
| `hactl ctx delete <name>`                                                                | Delete a context, its token, and its global selection                                                         |
| `hactl ctx token-set <name>`                                                             | Store the context's token in the OS keychain                                                                  |
| `hactl ctx verify`                                                                       | Check that the active context works: URL, token, install type and SSH access; prints the HA version and state |

Creating a context requires `--url` and `--install`, and `--container` for `docker`. `--ssh` is optional; without it, the context has no SSH access and commands that need SSH fail with `ssh_not_configured`. Over SSH, hactl reads the Home Assistant config at `/config`: on `haos` the SSH add-on must expose it there, on `docker` hactl reads it inside the container.

Every command except `verify` prints the context it worked on in the same shape as a `ctx list` entry:

```json
{
  "name": "home",
  "url": "https://ha.example.ts.net",
  "install": { "type": "docker", "container": "homeassistant" },
  "ssh": "lex@server",
  "token": "set",
  "active": { "source": "global", "path": "/Users/me/.config/hactl/config.json" }
}
```

`token` is `set`, `missing` or `unknown` (no keychain). `active` is only there on the active context and names the file that selects it: `source` `project` (a `.hactl.json`) or `global` (`config.json`), with its `path`.

### Tokens

Tokens live in the OS keychain only: macOS Keychain through `security`, or the Linux Secret Service through `secret-tool`. They are never written to a file, never printed, and never passed as a command-line argument. `hactl ctx token-set` reads the token from a hidden prompt on a terminal, otherwise from standard input:

```bash
printf %s "$TOKEN" | hactl ctx token-set home
```

### Errors

Every failure exits non-zero (for `usage_error`, 251 for an unknown command and 252 for bad flags or arguments; 1 for everything else), prints nothing on standard output, and starts its standard error with a stable code and a message. When the next step isn't clear from the message, a `hint:` line follows. Scripts can branch on the code:

| Code                    | Meaning                                                                |
| ----------------------- | ---------------------------------------------------------------------- |
| `usage_error`           | Wrong command, flag or argument                                        |
| `config_error`          | A config file is invalid; the message names the file and the key       |
| `context_not_found`     | The selected or named context is not defined                           |
| `no_context`            | No context is selected                                                 |
| `token_missing`         | The active context has no stored token                                 |
| `keychain_unavailable`  | The keychain tool is missing or failed                                 |
| `unreachable`           | The URL does not answer, or redirects                                  |
| `unauthorized`          | Home Assistant rejected the token                                      |
| `ha_error`              | Home Assistant returned an error or an unexpected response             |
| `ssh_not_configured`    | The command needs SSH, but the context has no `ssh`                    |
| `ssh_failed`            | SSH could not connect or log in without a prompt                       |
| `install_mismatch`      | The context's `install` does not match what Home Assistant reports     |
| `container_not_running` | The Docker container is not running, or the SSH user cannot run docker |
| `config_dir_missing`    | The config folder has no readable `.HA_VERSION`                        |
| `not_found`             | The requested entity, device, area or service does not exist           |
| `not_a_binary`          | `hactl upgrade` was run from source, not from a release binary         |
| `upgrade_not_writable`  | `hactl upgrade` cannot write to the folder the binary is in            |
| `download_failed`       | The downloaded binary failed its digest or version check               |

## Reading

`hactl get` reads entities, devices, areas and services from the active context over the WebSocket API. A list prints a JSON array sorted by `id`; an id prints one item in full. Resources refer to each other by id.

```bash
# Lights in the kitchen
hactl get entities --domain light --area kitchen

# One entity, with its attributes
hactl get entities light.kitchen
```

| Command                                                          | What it does                                      |
| ---------------------------------------------------------------- | ------------------------------------------------- |
| `hactl get entities [id] [--domain] [--area] [--device] [--all]` | Entities with a state; `--all` adds disabled ones |
| `hactl get devices [id] [--area]`                                | Devices                                           |
| `hactl get areas [id]`                                           | Areas                                             |
| `hactl get services [id] [--domain]`                             | Services; an id adds its fields                   |

An entity's area is its own area, otherwise its device's area; `areaFrom` says which (`entity` or `device`).

## Calling services

`hactl call <domain>.<service>` calls a service, waits for changes, and prints the changed states as `[{ "id", "state" }]`. It does not ask for confirmation.

```bash
hactl call light.turn_on --area kitchen --data '{"brightness_pct": 50}'

# A slow device
hactl call cover.open_cover --entity cover.garage --wait 30

# Fields of a service
hactl get services light.turn_on

# A service that returns data
hactl call weather.get_forecasts --entity weather.home --data '{"type": "daily"}' --response
```

`--entity`, `--area` and `--device` are repeatable and replace the same key in `--data`, a JSON object with the service's other fields. HA ignores targets that do not exist.

`--entity all` targets every entity of the service's domain, without asking: `light.turn_off --entity all` turns off every light, and `homeassistant.turn_off --entity all` everything that can be turned off.

`--wait <seconds>` sets how long to collect changes after HA replies: 2 by default, `0` to not wait. It always waits the whole time. `[]` means no change was seen in time, not that nothing changed. Past 5 seconds, only targeted entities, members of targeted groups and scenes, and devices commanded late (by a script, say) are reliably reported.

`--response` prints the service's response data instead of the changed states. `hactl get services <id>` shows `response` as `optional` or `required` for services that have it.

## Settings

Settings come only from config files, per key from the first that sets it:

1. the nearest `.hactl.json`, searching upward from the current folder
2. the global `config.json`

`hactl ctx list` shows which context is active and where that came from.

### Files

The config folder is `$XDG_CONFIG_HOME/hactl`, or `~/.config/hactl`:

- `contexts.json`: the context definitions. Only ever read from here.
- `config.json`: global settings, written by `hactl ctx use`.

hactl writes both files atomically, with mode 0600, in a folder with mode 0700.

### Project file

A `.hactl.json` selects the context for a folder and everything below it. Only the nearest one counts. `hactl ctx use --project <name>` writes one in the current folder:

```json
{ "context": "home" }
```

`.hactl.json` and `config.json` share one strict schema; an unknown key is a `config_error`. A setting is allowed in that schema only if any folder may set it safely: nothing that changes where a token is sent, how a host is reached, or what is executed. Those values belong in `contexts.json`, so a cloned repository can select a context but can never redirect its token.
