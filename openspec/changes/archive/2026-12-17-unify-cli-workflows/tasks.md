# Tasks

## 1. Resource addressing

- [x] 1.1 Register `get` by singular kind and separate folder names from CLI routes. Update help, hints, README and affected fixtures. Verify collection, item, singleton, export and rejected plural routes offline and compare v1 workspace paths and lock contents before and after.
- [x] 1.2 Replace search `--type` and hit `type` with `--kind` and `kind`. Verify a hit passes directly to `get`, old flags fail offline and unrelated flow and event payloads retain their fields.
- [x] 1.3 Resolve editor IDs in both directions via typed kind hooks for `related`. Update help and test renamed entities, missing and ambiguous mappings, runtime-only results and trace navigation.

## 2. Shared conventions

- [x] 2.1 Use `--event-context` in logbook, traces, examples and errors. Test tracing a recorded event across both commands, rejection of `--context` and unchanged connection selection.
- [x] 2.2 Share duration parsing and timer handling between restart and watch. Update help and test equivalent units, the five-minute default, invalid bare numbers before any request, long deadlines and unchanged recorder windows.
- [x] 2.3 Map integration removal results to `restartRequired` and update delete help. Verify true and false responses and absence of `requireRestart`.

## 3. Inventory and health

- [x] 3.1 Extend kind metadata search and collection filters to editor resources, helpers and dashboards. Document coverage and test ranking, native list order, ID reuse, YAML exclusion, optional fields and that narrowed searches avoid unrelated reads.
- [x] 3.2 Count pending updates in `overview` using existing states. Document the field and verify mixed update states without additional requests or changes to partial overview handling.
- [x] 3.3 Add typed live candidate enumeration for `sync status --unmanaged`. Document scope and test empty roots, missing directories, read-only resources, renames, unlocked files, explicit SSH selection, invalid combinations, denied reads and unchanged files and locks.

## 4. Stored configuration inspection

- [x] 4.1 Share bounded stored-document reads across explicit scans and expose `search --config`. Document coverage and test kind narrowing, repeated paths, default limits, templates, absent bodies, denied reads and no value snippets.
- [x] 4.2 Reuse literal reference extraction for `related --references`. Document the separate result shape and test sorted paths, missing targets, service references, list values, keywords and template exclusions. Verify apply and sync still enforce their own target sets.
- [x] 4.3 Add `check --references` after successful HA validation. Document issue fields and strict behavior; test missing versus unavailable targets, YAML failures, warnings, scan failures and no extra requests for plain `check`.

## 5. Integration verification

- [x] 5.1 Run `npm run check` and `openspec validate unify-cli-workflows --strict`. Check built help and current documentation for stale commands, excluding historical artifacts and intentional rejection tests.
- [x] 5.2 Exercise search to get to related, inventory to targeted pull preview, and deployed validation on a disposable HA instance. Verify read-only discovery on Container and HA OS where available, noting any unsupported sections or unverified paths.

## Workflow follow-up

- Commit implementation before archiving. Validate the merged specs and commit the archive separately.
