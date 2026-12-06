# Tasks

## 1. Snapshot schema and diff engine

- [x] 1.1 Create `src/snapshot.ts` with ArkType snapshot schema (`schemaVersion: 1`), scope normalization, and deterministic structural diffing across `entities`, `devices`, `areas`, `floors` and `labels` (omitting empty sections)
- [x] 1.2 Add unit tests in `tests/snapshot.test.ts` for diffing added, removed, changed, attribute-level, and identical snapshots

## 2. `hactl snapshot` and `hactl diff`

- [x] 2.1 Implement `src/commands/snapshot.ts` with `--domain`, `--area`, `--floor`, `--label`, `--all`, `--attributes`, `--out` (atomic write after redaction); register in `src/app.ts`
- [x] 2.2 Implement `src/commands/diff.ts` reading `<path>` or `-`, validating schema before connecting, applying snapshot `scope`, printing compact diff JSON, and supporting `--exit-code` (exit 2 on drift); register in `src/app.ts`
- [x] 2.3 Add CLI tests covering `--out` redaction, stdin `-`, invalid snapshot error, scoped diff, and `--exit-code`

## 3. Help and verification

- [x] 3.1 Update root `--help` in `src/app.ts` and verify `snapshot --help` and `diff --help` in `tests/help.test.ts`
- [x] 3.2 Run `npm run check` and verify all tests pass

## Workflow follow-up

- Archive the change after review.
