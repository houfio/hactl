# Proposal

## Why

Sync currently requires running from the directory containing the managed files. In a shared repository, names like `scripts/` can collide with unrelated project files. Users should be able to keep the entire sync workspace under `ha/` and run commands from the repository root or a subdirectory.

## What Changes

- Allow `{"workspace":"ha"}` alongside an optional `context` in the nearest `.hactl.json`. Resolve the path from that file, not the caller. An explicit `"."` selects the project directory; omission keeps the current working directory.
- Route `sync pull`, `push`, `status` and `forget` to that directory, including the v1 lock and writer guard. Never borrow another directory's lock or treat switching workspaces as removing its files.
- Allow a targeted pull to initialize a missing directory. Previews never create it. Reject unsafe paths rather than falling back.
- Preserve `workspace` on `ctx use --project`. Explain the layout, first pull and path semantics in CLI help. Leave explicit input paths relative to the caller.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `contexts`: Allow a project-only workspace setting independent of context selection and preserve it when editing the project.
- `git-sync`: Resolve and guard the configured workspace for every sync operation, including bootstrap and previews.

## Impact

Changes project settings, sync entry points and workspace guards, CLI help and tests. No new commands, dependencies, HA API changes, lock format changes or automatic file moves. Older clients reject the new project key when they read it; projects that omit it retain their existing layout.
