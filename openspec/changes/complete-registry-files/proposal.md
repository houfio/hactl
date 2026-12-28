# Proposal

## Why

Pulled registry files leave out every field that is not set. An enabled entity and one that its integration disabled give the same file, so nobody can tell from the workspace which it is. hactl also reports `noop` for `disabled: false` on such an entity, although Home Assistant allows enabling it. A configuration that needs these entities cannot be set up from files. The temperature and humidity sensors of an area are missing from the files altogether.

## What Changes

- **BREAKING** `sync pull` and `get --config` write every managed field of areas, floors, labels, entities and devices, with `null` or `[]` for what is not set.
- Write `disabled` and `hidden` as `false` when off, `true` when a user turned them on and `null` when something else did, such as the integration.
- **BREAKING** `disabled: false` and `hidden: false` lift a restriction set by the integration. `null` and leaving the field out keep it.
- **BREAKING** Manage `temperatureEntity` and `humidityEntity` of areas. Documents without them clear them.
- Report such a pending change in `sync status` and in previews, and whether it needs a restart.
- Show who disabled or hid an entity or device in `get`.

Existing files stay valid and are not rewritten for this alone.

Out of scope: writing defaults for automations, scripts, scenes, helpers and dashboards, enabling an item that is off because its device or config entry is, returning an item to its integration's default, and managing other entity settings, such as display units, voice exposure and categories, or area pictures.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `apply`: Give an explicit `false` its own meaning for entity and device flags, and manage area sensors.
- `git-sync`: Write complete registry files and restore enabled items.
- `resources`: Export complete registry documents and show the source of a disabled or hidden state.

## Impact

Changes the registry kinds, pull, status and `get --config`. The lock format does not change. Hashes change only for areas that have one of these sensors: they show as changed in Home Assistant until the next pull, and push refuses them with `conflict` until then. Files that already contain `disabled: false` can enable entities on the next push, which the preview shows.
