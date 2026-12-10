# Proposal

## Why

After `prune-owned-resources`, removing an entry deletes automations, scripts, scenes, dashboards and helpers, but custom components still only grow: a file dropped from the workspace folder blocks the plan and a removed component entry can only be released. A migration that renames or drops a module, or retires a whole component, then needs manual SSH work outside the reviewed, guarded flow.

## What Changes

- Sync removes live component files that the workspace folder no longer contains, as part of an approved update, instead of reporting them unsupported.
- A removed custom-component entry with a baseline plans as a prune of the whole `custom_components/<domain>` folder, following the pruning rule from `prune-owned-resources`.
- A component prune is blocked while HA has an integration entry for that domain, naming `hactl integration delete <entry-id>`. The check repeats immediately before dispatch.
- The remote write removes files after moving new ones into place, under the same live-hash guard, prints each removal, removes folders left empty (ignoring runtime caches) and never touches paths outside the component folder.
- Removed files are backed up with replaced files before the write: in the private sync preimage for sync, and in the standard backup for `components push`, so `rollback` restores them.
- An interrupted or ambiguous removal reports each removed file as verified, unknown or untouched, and the baseline advances only after verification.
- `components push` keeps refusing a source that omits live files unless `--remove-missing` is given; with it, the dry run and result list `removed` files. A source with no files is refused with `--remove-missing`.
- **BREAKING** The `sync`, `sync plan`, `components push` and `rollback` help drop "never removes live files" and describe the new behavior.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `git-sync`: replaces the component deletion refusal with file removal, whole-component prunes and the integration-entry block.
- `custom-component-commands`: `components push --remove-missing`, removed files in backups and in write outcomes.
- `config-workflows`: component rollback restores files a push removed.

## Impact

- `src/components.ts`: remote write script gains a removal list and empty-folder cleanup; `pushComponent` backs up removed files, accepts removals and whole-tree removal; `classifyWrite` covers removed files.
- `src/sync.ts`, `src/sync-kinds.ts`: plan and apply component removals and prunes; the integration-entry check; preimages hold removed files.
- `src/commands/components.ts`, `src/commands/rollback.ts`, `src/commands/sync.ts`: flag and help.
- Tests use the SSH test double for the TypeScript side; the BusyBox scripts are verified by running them in a container on the local podman instance, since the local test context has no SSH route.
- Depends on `prune-owned-resources`: implement and archive it first.
