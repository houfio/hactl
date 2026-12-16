# Proposal

## Why

YAML packages cannot edit UI-managed entries in place or configure entry-only integrations such as Workday. Let people and agents follow HA's own configuration and options forms without SSH, preserving entry identity without pretending the forms are editable configuration exports.

## What Changes

- Add `flow available`, `start`, `options`, `show`, `submit` and `abort` for HA's configuration and options protocol. No domain, integration source, step ID or menu branch allowlist.
- Discover handlers from HA, not a support table. Check options per entry. Built-ins, overrides and custom integrations follow the same rules. Availability does not guarantee that every subsequent step is supported.
- Normalize forms and menus at runtime. Separate safe defaults from suggestions, withhold free-text values and stop on sensitive or unsupported steps. Return a reference for the next invocation in the same HA context. Submitting a form is not a patch: omitted values may reset.
- Keep installed resources under `get`. No sync, automatic progression, credential flows or simulated previews. Defer reconfiguration until identity and completion can be verified separately.

## Capabilities

### New Capabilities

- `config-flows`: Discover advertised handlers, follow supported steps and recover from errors.

### Modified Capabilities

- `cli`: Separate read-only handler discovery from stateful commands in help.

## Impact

New Commander group, authenticated HA operations and navigation from helper and integration help. No local sessions, new dependencies, per-integration configuration adapters or lock format changes.
