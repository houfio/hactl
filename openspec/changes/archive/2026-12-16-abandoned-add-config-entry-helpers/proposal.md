# Abandoned: config-entry helper adapters

**Decision (2026-12-16):** Not implemented. The proposed spec changes do not apply.

The two adapters would rely on integration-specific diagnostics, allow duplicate
creation on retry and leave sync unable to recreate missing entries. That cost
does not justify the limited coverage. Revisit if Home Assistant exposes a
broader, reliable configuration export and a reproducible creation path.

## Why

Helpers backed by config entries are absent from the storage helper workflow. A user should be able to create a daily utility meter, export its settings, review subsequent edits and verify what HA actually saved.

## What Changes

- Extend `get helpers` and `apply helper` to UI-created `utility_meter` and `derivative` entries. Discover by metadata and read complete settings from targeted, supported diagnostics only.
- Create explicitly with `<domain>.new`, return the assigned ID, then pull by `<domain>.<entry_id>` for ongoing sync. Never infer identity from a title or a generated entity.
- Depend on `unify-apply-semantics`. Apply and sync describe all managed settings, not a partial options form. Default or clear omitted optional fields, reject missing required values and refuse immutable differences or unrepresentable resets before writing.
- Use supported config and options flows for writes. Reject ambiguous outcomes and incomplete reads. Never start flows during reads or previews.
- Protect against automatic deletion and recreation. Defer templates, groups and thresholds until a complete read-only representation is available; a visible edit form is insufficient.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `resources`: config-entry helper discovery, identity and reproducible file form.
- `apply`: explicit creation, validated options updates and read-back.
- `git-sync`: tracking existing helper entries without implicit creation, deletion or fabricated entity references.

## Impact

Extend the helper kind and its typed capabilities, flow requests, error handling, tests and contextual help. Keep storage helpers, integration management and version 1 locks intact. No SSH, direct storage access, general flow interpreter or new dependency.
