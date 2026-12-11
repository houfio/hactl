# Tasks

## 1. Shared read

- [x] 1.1 Add the `diagnostics/list` read and a download helper for `/api/diagnostics/config_entry/<entry>[/device/<device>]` that maps 404 to `not_found` and keeps HA's 401 handling; verify through the tests in groups 2 and 3

## 2. Config entry diagnostics

- [x] 2.1 Add `--diagnostics` to `hactl get integrations` with the ID and flag checks from "Diagnostics flag needs an ID"; verify the `usage_error` scenarios in `tests/diagnostics.test.ts` open no connection
- [x] 2.2 Print the entry's download unchanged and fail with `not_found` when its integration offers no config entry diagnostics; verify the "Config entry diagnostics" scenarios in `tests/diagnostics.test.ts`
- [x] 2.3 Document the flag, output, admin-token need and size in `hactl get integrations --help`; verify the help test passes

## 3. Device diagnostics

- [x] 3.1 Add `--diagnostics` to `hactl get devices`, printing `[{ entry, domain, diagnostics }]` sorted by entry and failing with `not_found` when no entry offers device diagnostics; verify the "Device diagnostics" and filter scenarios in `tests/diagnostics.test.ts`
- [x] 3.2 Document the flag, output, admin-token need and size in `hactl get devices --help`; verify the help test and `npm run check` pass

## 4. Instance check

- [x] 4.1 On a local test instance, read entry and device diagnostics for an integration that offers both, and verify the output matches the HA UI download

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
