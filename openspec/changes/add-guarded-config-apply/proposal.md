# Proposal

## Why

AI agents using Home Assistant frequently need to read, create and iterate on automations, scripts and scenes, yet raw config APIs have no guardrails against hallucinated entity/service ids, concurrent UI edits, silent save failures, or accidental overwrites. Separating config reads under `hactl get` and putting config mutations behind dedicated guarded commands (`hactl apply`, `hactl rollback`) preserves `hactl`'s clear read-vs-write boundary while giving AI agents pre-flight reference validation, dry-run diffs, optimistic concurrency, automatic local backups, and post-write read-back verification.

## What Changes

- New read-only commands `hactl get automations [id]`, `hactl get scripts [id]` and `hactl get scenes [id]`: list summaries (with `--limit`, `--count`) or fetch one resource's full redacted configuration plus its canonical SHA-256 `hash`.
- New mutating command `hactl apply <automation|script|scene> <id> --file <path|->` (or `--delete`):
  - Pre-flight reference validation against live entities, areas, devices, floors, labels and services before touching HA (rejects unknown references with `not_found` unless `--allow-unknown-refs` is set).
  - `--dry-run`: previews `{ operation, kind, id, currentHash, nextHash, diff, issues }` without modifying HA.
  - `--if-hash <sha256>`: optimistic concurrency check failing with `conflict` if the live config changed since it was read.
  - Automatic local backup stored under `$XDG_STATE_HOME/hactl/backups/` (mode `0600`) before every update or delete, plus post-write read-back verification.
- New mutating command `hactl rollback <backup-id>`: restores a previously backed-up automation, script or scene (supports `--dry-run`).
- New stable error code `conflict` in `src/errors.ts`.
- **BREAKING** (for the `queries` invariant): `hactl call`, `hactl apply` and `hactl rollback` are now the commands that can change the instance; root `--help` explicitly lists both read-only and mutating commands.

## Capabilities

### New Capabilities
- `config-workflows`: reading (`get automations|scripts|scenes`) and guarded mutation (`apply`, `rollback`) of automations, scripts and scenes with reference validation, dry-run diffs, hash preconditions, local backups and read-back verification.

### Modified Capabilities
- `config`: define the hactl state folder (`$XDG_STATE_HOME/hactl`, or `~/.local/state/hactl` when unset or empty) with mode `0700` and `0600` backup files.
- `connections`: reuse the shared `src/ha.ts` HTTP transport for config `GET`/`POST`/`DELETE` requests.
- `resources`: add `automations`, `scripts` and `scenes` to `hactl get` help.
- `queries`: update the top-level read-vs-write command boundary to name `call`, `apply` and `rollback` as the commands that can change the instance.
- `redaction`: cover `get automations|scripts|scenes`, `apply --dry-run` diffs, and `rollback` outputs under the shared redaction guarantee.

## Impact

- New commands: `src/commands/get/automations.ts`, `src/commands/get/scripts.ts`, `src/commands/get/scenes.ts`, `src/commands/apply.ts`, `src/commands/rollback.ts`.
- New helpers: `src/config-store.ts` (canonical JSON hashing, structural diff, reference validation, local backup storage in `$XDG_STATE_HOME/hactl/backups/`), generalized HTTP helper in `src/ha.ts` (`getJson` taking method, optional JSON body, and timeout).
- New error code `conflict` in `src/errors.ts`.
- Root `--help`, `get --help`, `apply --help`, `rollback --help`; unit tests in `tests/`.
- No new dependencies (JSON input supported natively; YAML support optional via a small parser if desired during implementation, noted in design).
