# Proposal

## Why

Operators need to inspect and deploy explicitly allowed custom components without tying file transfer to Git or giving a checkout general SSH access.

## What Changes

- Add `hactl components pull <domain>` and guarded `hactl components push <domain>` over the context's existing SSH route (the HAOS SSH app's `/config`, or `docker exec` into the container).
- Add a per-context allowlist of component domains to `contexts.json`, managed with `hactl ctx set`.
- Fingerprint trees by a manifest of regular files and SHA-256 digests, excluding the `__pycache__` folders and `.pyc` files Python writes at runtime, which otherwise make every live tree differ from its source.
- Add read-only previews, a remote manifest-hash precondition, verified read-back and private preimages. Report that a restart is required after a verified change, without restarting.
- Make the local test instance reachable over SSH through the Docker route, so pushes can be exercised on it.
- Out of scope: removing live files, installing dependencies, arbitrary remote paths or commands, and checking or restarting HA.

## Capabilities

### New Capabilities

- `custom-component-commands`: Allowlisted, standalone custom-component transfer with verified remote file state.

### Modified Capabilities

- `contexts`: The component allowlist in the context shape and `ctx set`.

## Impact

Adds a binary-capable SSH runner (`src/run.ts` only handles text today), a bounded tree transfer over `tar`, and remote checks with `find`, `stat` and `sha256sum`, which both routes provide. Extends `scripts/dev-ha.ts` with an SSH sidecar.
