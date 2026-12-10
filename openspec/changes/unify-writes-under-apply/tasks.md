# Tasks

## 1. Apply core

- [ ] 1.1 Introduce the kind adapter interface and move `apply`'s shared flow (input parsing, `--dry-run` output, optional `--if-hash` recheck, no-op, verified result) onto it; verify existing automation/script/scene apply tests pass with YAML and JSON input
- [ ] 1.2 Remove backups, `--if-absent` and `hactl rollback` (command, backup store, tests); verify `hactl rollback` is an unknown command and no apply path writes to the state folder
- [ ] 1.3 Port helpers and dashboards to adapters: dashboard metadata in the file, metadata flags and `--patch` removed, `--if-hash` optional; verify create, update, no-op, delete and YAML-mode/panel conflicts in tests

## 2. Registry, integration and component kinds

- [ ] 2.1 Add `area`, `floor` and `label` adapters with merge semantics and name-derived create, plus `entity` and `device` metadata adapters (`entityId` rename, orphan-only entity delete); delete `hactl registry`; verify ported registry tests cover reference checks and read-back
- [ ] 2.2 Add the `integration` delete-only adapter with impact in the dry-run diff and `requireRestart` in the result; delete `hactl integration`; verify reload is documented as `call homeassistant.reload_config_entry` in `apply` and `call` help
- [ ] 2.3 Add the `component` adapter (`--dir`, exact mirror, `restartRequired`, delete blocked by an integration entry) and `get components [domain]`; delete `hactl components` and the context `components` allowlist and `ctx set --component`/`--no-components`; verify with tests and against the dev instance (`npm run dev:up`) with its SSH sidecar
- [ ] 2.4 Keep `sync` building and its tests passing after the adapter moves and the allowlist removal

## 3. Reads and call

- [ ] 3.1 Make `get automations|scripts|scenes|helpers|dashboards <id>` print `config` (and dashboard metadata) exactly as `apply --file` accepts; verify a `get` → `apply` round-trip is a `noop` in tests
- [ ] 3.2 Make `call` request and print the response for services that require one, reject `--wait` for them, and delete `hactl query`; verify `hactl call weather.get_forecasts` against the dev instance (`npm run dev:up`)

## 4. Help and docs

- [ ] 4.1 Update root help classification, `apply --help` (every kind, file shapes, merge vs replace, no backups), `get --help`, `call --help`, `ctx set --help` and README; verify `npm run check` passes
- [ ] 4.2 Verify against the dev instance (`npm run dev:up`): apply an automation from YAML, create and delete a helper and a dashboard, rename an area, update an entity's area, preview an integration delete, and push and remove a custom component

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
