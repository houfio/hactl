# Design

## Context

Depends on `unify-apply-semantics`, not on Energy. In HA Core 2026.12.2 `config_entries/get_single` returns metadata, not stored options. The schema flow creates options, but the edit form exposes only a subset. `components/utility_meter/diagnostics.py` and `components/derivative/diagnostics.py` supply entry options through the existing per-entry diagnostics download. Templates, thresholds and groups lack that read path.

## Goals / Non-Goals

Add complete, verifiable settings for two UI domains without changing storage helpers. No direct storage access, SSH, arbitrary config entries, automated recreation, multi-step flow engine or assumed portability of HA-assigned IDs.

## Decisions

- Extend the helper kind rather than creating separate commands. Keep its storage path independent. Join user-source entries to entity registry rows by entry ID for discovery; expose sorted entity IDs, not registry-internal keys. Do not fetch every diagnostics bundle. Never infer identity from mutable titles or generated entities.
- On detail and write preflight, confirm domain, UI origin and ID. Reuse `getDiagnostics` and extract only matching `data.config_entry.options`. Validate entry schema, supported versions and option completeness, including creation-only fields. Never log or persist the rest of the response. Reject redaction, nonempty unsupported settings, mismatched identity and unavailable handlers. Distinguish an absent entry from a failed diagnostics lookup.
- Treat `<domain>.new` as an explicit create request only, not a resource or an idempotency key. Reject a hash guard on that sentinel. Check admin access and diagnostics availability before creation. Domain handlers can register on first load: for an unloaded domain use only a tested adapter and require the handler after setup. Return the actual assigned ID after verification. Use `get helpers` and targeted pull to establish ownership. Do not repeat a create after a timeout or rely on title uniqueness.
- Reuse typed per-target capability checks for create, delete, reference providers and workspace validation. Move domain variation behind the helper definition. Config-entry files do not predict generated entity IDs; validate actual source references and preserve existing storage helper dependencies.

| Domain | Creation-only | Editable | Defaults and resets |
| --- | --- | --- | --- |
| `utility_meter` | name, cycle, offset, tariffs, net_consumption, delta_values | source, periodically_resetting, always_available | offset 0, tariffs empty, optional flags false |
| `derivative` | name | source, round, time_window, unit_prefix, unit_time, max_sub_interval | round 2, unit_time `h`; omit optional prefix/interval to clear |

Normalize desired settings independently of live options, including numeric and duration forms. Compare the complete result, not just mutable fields. If an omission changes an immutable value or a reset cannot be expressed reliably, block rather than preserve live state or recreate. Never infer support from a form default.

### Flow execution

Use the authenticated config entry flow endpoints under `/api/config/config_entries/flow` and `/api/config/config_entries/options/flow`. Start only at execution, inspect the expected single form (`user` or `init`), submit only supported inputs and require successful completion. Validate known constraints locally first. Abort unfinished flows owned by this invocation when possible. Unexpected steps, errors or ambiguous completion stop the operation. No flow initiation for status, previews, pull, validation or no-ops.

Re-read the assigned entry after creation or reload. Bound retries to transient read availability; never retry a mutation. Verify the complete canonical hash. Report assigned IDs and uncertain outcomes even when verification fails; leave unverified locks untouched.

## Risks / Trade-offs

Diagnostics are version-sensitive and may not be available before setup. Prove actual HTTP response shape, availability before first creation and reset semantics with disposable HA before enabling each adapter. If a required capability is absent, block that operation and report it rather than falling back to a partial form. An existing entry may be visible but not exportable.

## Migration Plan

No changes to existing helper IDs, lock entries or integration deletion. Older clients cannot parse these domains; preserve copies and forget their managed files before downgrade. Add another domain only with a complete read-only export, supported write path and verified round trip.
