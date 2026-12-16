# Proposal

## Why

One native HA package can define several related helpers and automations. Users need to version its actual YAML, not reconstruct it from generated entities.

## What Changes

- Inspect packages with `get packages`, export exact text with `--source`, deploy via `apply package` and remove via `delete package`.
- Track `packages/<id>.yaml` using SSH, byte hashes and v1 locks. Only explicit `init packages` may add the include to the main configuration. Never activate changes automatically.
- Add `check --strict` for deployments where HA warnings must block activation.

## Capabilities

### New Capabilities

- `packages`: Supported include layout, source ownership and guarded deployment.

### Modified Capabilities

- `resources`: SSH-backed package reads.
- `apply`: Distinguish source input, previews and hashing from JSON documents.
- `git-sync`: Preserve original package bytes through workspace operations.
- `cli`: Distinguish source export from editable JSON.
- `diagnostics`: Opt into failing on configuration warnings.

## Impact

Builds on the separate deletion command. Extends the kind registry, SSH file operations, workspace handling and check. No new dependency, HA-side agent or lock version.
