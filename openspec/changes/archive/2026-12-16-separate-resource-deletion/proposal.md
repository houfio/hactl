# Proposal

## Why

`apply` promises document replacement, yet `apply integration` only accepts deletion. Make destructive intent visible in the verb, including in logs and scripts.

## What Changes

- **BREAKING** Replace `apply <kind> <id> --delete` with `delete <kind> <id>` without aliases. Drop `apply integration`.
- Preserve guards, impact previews, verification and per-kind restrictions. Distinguish remote removal from local `sync forget` and `ctx delete`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `apply`: Separate document and removal inputs while sharing write semantics.
- `cli`: Generate contextual deletion help and identify remote writes.

## Impact

Commander routes, kind declarations, shared planning, tests and usage examples. Existing scripts must change; no HA data, sync policy or lock migration.
