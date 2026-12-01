# Proposal

## Why

Installing `hactl` means picking the right asset from a release by hand, and updating it means doing that again. An installer one-liner and a self-upgrade command make both a single step, for people and for agents.

## What Changes

- New `install.sh` at the repo root, served from `main` through raw.githubusercontent.com. It installs the latest release binary for the current platform, or the version in `HACTL_VERSION`, into `~/.local/bin` or `HACTL_INSTALL_DIR`. It checks the download against the digest GitHub publishes for the asset.
- New command `hactl upgrade [version]`: replaces the running binary with the latest release, or with the given version (downgrades included). It checks the download against the digest GitHub publishes for the asset and against the binary's own `--version` before swapping it in, and prints the result as JSON.
- New error codes `not_a_binary`, `upgrade_not_writable` and `download_failed`.
- The README install section becomes the one-liner and `hactl upgrade`, replacing the manual download steps.

Out of scope: Windows, Intel Macs and musl Linux (still unsupported), checking for updates in the background, a `--check` flag, and Homebrew or npm distribution.

## Capabilities

### New Capabilities

- `installation`: the installer script: platform detection, version selection, install location, and how it fails.
- `upgrade`: the `hactl upgrade` command.

### Modified Capabilities

None. The binary names it relies on come from the `releases` capability in the unarchived `add-binary-releases` change; this change must be applied after it, and replaces the README steps that change requires.

## Impact

- New files: `install.sh`, `src/commands/upgrade.ts`, and a small release-lookup and download module; `src/app.ts` registers the route.
- `src/errors.ts`: three new codes. `README.md`: install section, upgrade row, error codes (the README test requires every code documented).
- No new dependencies: `curl`, POSIX `sh` and `sha256sum` or `shasum` for the installer; Node's built-in `fetch` for upgrade.
