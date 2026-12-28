# Proposal

## Why

Pulled registry files leave out every field that is not set. An enabled entity and one that its integration disabled give the same file, and hactl cannot enable the latter, although Home Assistant allows it. The temperature and humidity sensors of an area are missing from the files altogether.

## What Changes

- **BREAKING** `sync pull` and `get --config` write every managed field of areas, floors, labels, entities and devices, including unset ones.
- **BREAKING** `disabled` and `hidden` are `false`, `true` for a user's choice or `integration`. Leaving them out means `false`, like any other default, so it also enables an item that its integration disabled.
- **BREAKING** Manage `temperatureEntity` and `humidityEntity` of areas. Leaving them out clears them.
- **BREAKING** `get` uses the same values for `disabled` and `hidden`, plus `device` and `config_entry` for an item that is off because of its owner.
- Report when enabling an item needs a restart.

Out of scope: writing defaults for automations, scripts, scenes, helpers and dashboards, returning an item to its integration's choice, and managing other entity settings, such as display units, voice exposure and categories, or area pictures.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `apply`: Enable items that their integration disabled or hid, and manage area sensors.
- `git-sync`: Write complete registry files.
- `resources`: Export complete registry documents and show disabled and hidden states with the values used in files.

## Impact

Builds on `simplify-sync-model`, which has to be done first. Changes the registry kinds, pull and `get --config`. The lock format does not change. Items that their integration disabled or hid, and areas with one of the sensors, show as changed in Home Assistant until the next pull, and push skips them until then. Other items stay clean and their files are not rewritten.
