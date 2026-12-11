# Proposal

## Why

Integration diagnostics hold data no other Home Assistant API offers, such as which fabrics (controllers) each Matter node is commissioned to. Removing `hactl diagnose` also removed the only way to read them, so tools that showed, for example, whether a Matter device is also paired with another controller lost that information.

## What Changes

- `hactl get integrations <entry-id> --diagnostics` prints the config entry's diagnostics download as Home Assistant returns it.
- `hactl get devices <id> --diagnostics` prints the device's diagnostics from each of its config entries that offers device diagnostics, as `[{ entry, domain, diagnostics }]`.
- `--diagnostics` needs an ID and cannot be combined with `--limit` or `--count`. An entry or device without diagnostics support fails with `not_found`. Both reads need an admin token, use no SSH, and are documented in the commands' `--help`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `diagnostics`: new requirements for config entry and device diagnostics reads.

## Impact

- Code: `src/concepts/integration.ts`, `src/concepts/device.ts`, a `diagnostics/list` read and the HTTP download; `tests/diagnostics.test.ts`.
- Uses HA's admin-only `/api/diagnostics/config_entry/<entry-id>` and `/api/diagnostics/config_entry/<entry-id>/device/<device-id>`. Output can be large and is printed unredacted beyond what the integration itself redacts, like every other hactl read.
