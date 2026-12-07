# Proposal

## Why

The CLI can report unhealthy config entries but cannot reload or remove them, and `related` and `search` cannot start from a config entry.

## What Changes

- Add `hactl integration reload <entry-id>`. Refuse entries HA cannot unload or that are disabled: HA accepts both requests, but leaves the first failed until a restart and does nothing for the second. Report HA's restart flag and the entry state observed afterwards.
- Add `hactl integration delete <entry-id>` with a read-only `--dry-run` impact preview built from the entity and device registries, an `--approve <hash>` guard, and verification that the entry is gone.
- Add the `integration` kind to `related` (config-entry IDs) and to `search` (entry IDs, titles and domains).
- Make the `queries` effect rule open-ended, so each command states its own effect in its capability spec.
- Out of scope: setup, options and reconfigure flows; entity references inside entry settings, since HA exposes neither an index of them nor a read of entry settings; automatic restarts.

## Capabilities

### New Capabilities

- `integration-lifecycle`: Standalone reload and reviewed removal of config entries.

### Modified Capabilities

- `discovery`: The `integration` kind in `related` and `search`.
- `queries`: Effect classification that each capability states for its own commands.

## Impact

Adds an `integration` route group in `src/app.ts` over HA's config-entry REST endpoints (admin token), `config_entries/get_single` and the registry lists. No SSH. Widens the `conflict` error meaning beyond apply guards.
