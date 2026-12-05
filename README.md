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

Create a long-lived access token in your Home Assistant profile. Use a token from an admin account
if you want to read logs. Tokens are kept in the OS keychain. On Linux, you need a running
Secret Service and the `secret-tool` command (`libsecret-tools` on Debian and Ubuntu).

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
The nearest `.hactl.json` can override your global choice; `hactl ctx list` shows which
context this directory is using.

```bash
hactl get entities --domain light
hactl query todo.get_items --entity todo.shopping
hactl template "{{ states('light.kitchen') }}"
hactl call light.turn_on --entity light.kitchen --dry-run
hactl logs --follow
```

Replace the example entity IDs with ones from your instance. `call --dry-run` previews
targets without running the service. `query` runs only services that Home Assistant marks
as requiring a response; whether a service makes changes depends on its integration.
Results are JSON, except logs and string results from templates, which are plain text.
Press Ctrl+C to stop following logs.

Start with `hactl --help`, or add `--help` to any command or command group for details.
