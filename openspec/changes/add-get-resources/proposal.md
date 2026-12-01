# Proposal

## Why

`hactl` can define and verify contexts, but cannot yet show anything that is in a Home Assistant instance. Reading comes first: it is what both people and scripts need before changing anything. The useful answers ("which lights are in the kitchen", "what does this device expose") need HA's entity, device and area registries, which are only available over the WebSocket API, so this change also adds the WebSocket transport that later read commands reuse.

## What Changes

- New `hactl get` command group: `get entities [id]`, `get devices [id]`, `get areas [id]`. `hactl get` alone prints its help.
- Lists print a JSON array sorted by `id`, with a few fields per item; a single id prints one object with the full detail. Absent fields are left out, never `null`.
- Resources refer to each other by id (`area`, `device`), so output can feed the next command.
- An entity's area is its own area, otherwise its device's area, as in the HA UI.
- `get entities` shows every entity that has a state; `--all` adds disabled entities, marked `"disabled": true` and without a state. Filters: `--domain`, `--area`, `--device`. `get devices` filters by `--area`.
- A WebSocket client for the HA API: one connection per command, authenticated with the context's token inside the socket, mapped to the existing `unreachable`, `unauthorized` and `ha_error` codes.
- New error code `not_found` for an id that does not exist.

Out of scope: floors, labels and automations as resources; a table output format; changing anything in HA.

## Capabilities

### New Capabilities

- `resources`: reading HA's entities, devices and areas with `hactl get`: output shape, references, filters, and which entities are shown.

### Modified Capabilities

- `connections`: adds the WebSocket transport and how its failures map to the connection error codes.

## Impact

- New source areas: a WebSocket client, the `get` route map with three commands, and the joins between states and the registries.
- `HactlContext` gains a WebSocket factory so tests can fake HA's WebSocket API.
- New error code `not_found` in `src/errors.ts` and `README.md`.
- `README.md`: a section for `hactl get`.
- No new dependencies: Node's built-in `WebSocket`.
