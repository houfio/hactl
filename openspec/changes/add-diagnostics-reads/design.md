# Design

## Context

`hactl diagnose --diagnostics` (removed by `trim-read-commands`) read `diagnostics/list` over WebSocket to learn which domains offer `config_entry` and `device` handlers, then fetched `/api/diagnostics/config_entry/<entry>[/device/<device>]` over HTTP. It kept only `data` and `issues`. Redaction has since been removed from hactl.

## Goals / Non-Goals

**Goals:**
- Raw diagnostics reachable from the concepts they belong to.

**Non-Goals:**
- Bundling diagnostics with other reads, filtering or summarizing them.
- Diagnostics for every entry of an integration at once; list entries with `get integrations --domain` first.

## Decisions

- **Flags on existing `get` commands, not a `get diagnostics` concept.** Diagnostics are a view of a config entry or device, and HA's API addresses them that way. A separate command would take either an entry ID or a device ID in one positional and need to guess which. Alternative: `hactl get diagnostics <id>`; rejected for that ambiguity and because it is not a resource that can be listed.
- **Print the download unchanged.** The entry form prints HA's whole JSON, including its system and manifest sections, so it matches the file the HA UI downloads. Alternative: keep only `data` and `issues` as `diagnose` did; rejected because "as HA returns it" is simpler to document and a caller can pick fields itself.
- **Device output is an array.** A device can belong to several config entries, each with its own download, so the device form wraps each download with its `entry` and `domain`.
- **Support check before download.** `diagnostics/list` decides `not_found` for unsupported integrations, so a missing handler is not confused with a refused or failed request. An HTTP 404 from the download is also `not_found`.

## Risks / Trade-offs

- [Downloads can be several megabytes for large Matter or Zigbee networks] → Documented in `--help`; output is streamed to stdout as one JSON document like other reads.
- [Downloads may include credentials an integration does not redact] → Same stance as every other read since redaction was removed; `--help` says so.
