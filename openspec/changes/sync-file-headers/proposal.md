# Proposal

## Why

Device files in a sync workspace are named after opaque registry IDs and hold only user-set metadata (`name`, `area`, `labels`, `disabled`), so a device that was never renamed in Home Assistant gives no hint in its file or its file name which piece of hardware it is. Browsing the workspace in an editor or reviewing a Git diff means looking each ID up with `hactl get devices <id>`.

## What Changes

- `hactl sync pull` starts files of kinds that define a header with one generated comment line, `# hactl: <text>`, describing the live item. Comments are not part of the file form, so the lock and push are unaffected.
- Devices are the first kind with a header: manufacturer, model, Home Assistant's own device name and the integration domains, e.g. `# hactl: Acme X1 Lamp, Desk lamp (zha)`.
- The header is kept current: when a file already matches the live item but its `# hactl:` first line is stale, missing or no longer wanted, pull fixes only that line and keeps every other byte. **BREAKING**: for kinds with a header, pull no longer leaves matching files strictly byte-for-byte unchanged; a first line starting with `# hactl:` belongs to hactl.
- Kinds without a header keep today's behavior exactly; a `# hactl:` line in their files is left alone.
- `hactl sync pull --help` documents the header line and its refresh rule.

## Capabilities

### New Capabilities

### Modified Capabilities
- `git-sync`: pulled files of kinds with a header start with a generated `# hactl:` line, and "Pull leaves matching files untouched" gains an exception for that line.

## Impact

- `src/kinds/kind.ts`: a new optional, kind-agnostic `header` hook on `FileSync`.
- `src/kinds/device.ts`: the device header text.
- `src/commands/sync.ts`: writing the header on full writes, refreshing it on matching files, and the `sync pull` help text.
- `tests/git-sync.test.ts`: header write and refresh behavior.
- `hactl-lock.json`: no format change; hashes are still computed over the parsed file form.
