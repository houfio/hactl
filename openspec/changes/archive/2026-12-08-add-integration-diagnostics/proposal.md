# Proposal

## Why

Integrations publish diagnostics with data no other API offers, such as each Matter node's product name and paired controllers. HA's UI lets an admin download them, but `hactl diagnose` cannot include them, so users fetch them with separate scripts.

## What Changes

- `hactl diagnose --integration <domain> --diagnostics` adds each matching config entry's diagnostics to the bundle.
- `hactl diagnose --device <id> --diagnostics` adds that device's diagnostics from each of its config entries that supports them.
- The bundle keeps HA's `data` and `issues` and leaves out HA's system information, custom component list, manifest and setup times. hactl's shared redaction runs on top of the integration's own.
- Integrations without diagnostics support, and refused reads, are named in `unavailable`.

## Capabilities

### New Capabilities

### Modified Capabilities

- `diagnostics`: Integration and device diagnostics in the `diagnose` bundle.

## Impact

Uses `diagnostics/list` over WebSocket and HA's admin-only `/api/diagnostics/config_entry/<entry-id>` and `/api/diagnostics/config_entry/<entry-id>/device/<device-id>` endpoints, without SSH. Output can be large.
