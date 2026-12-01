# Tasks

## 1. Context shape

- [x] 1.1 Change the context schema to `{ name, url, install: { type: 'haos' } | { type: 'docker', container }, ssh?: string }` with unknown keys rejected, remove `resolveContext` and `ResolvedContext`, and verify the valid and invalid fixtures and the `haos` and `docker without a container` scenarios
- [x] 1.2 Make the SSH checks in `ctx verify` use `/config` (directly on `haos`, through `docker exec '<container>'` on `docker`) with the new `config_dir_missing` hints, and make the `install_mismatch` hint for a `haos` context suggest `--install docker --container <name>`; verify the no-SSH-target, container-stopped and both no-config-folder scenarios and the exact remote commands

## 2. Context entry

- [x] 2.1 Add `has(name)` to the keychain interface (macOS without `-w`, Linux `lookup` with the value discarded) and to `FakeKeychain`, and verify both backends with fake tools, including that `has` never prints the token
- [x] 2.2 Implement `contextEntry`, `activeState` and `tokenState`, and verify with unit tests: trailing slash dropped, absent `ssh` left out, `active` for each source, `token` `unknown` on any keychain error

## 3. Commands

- [x] 3.1 Make `ctx list` print entries and fail with `context_not_found` on an undefined selection; verify the active-marker, project-file, environment, no-keychain and unknown-selection scenarios
- [x] 3.2 Rework `ctx set` for the new shape (`--container` required for `docker`, `--install haos` drops the container, `--config-dir` removed, `--no-ssh` added) and print the entry; verify the create, partial-update, switch-to-haos, invalid-input, remove-SSH and conflicting-flags scenarios
- [x] 3.3 Make `ctx use`, `ctx token-set` and `ctx delete` print the entry (delete: as it was before), and verify the switch, overridden-by-project-file, store, and delete-the-selected-context scenarios
- [x] 3.4 Make `ctx verify` print only `{ version, state }`, and verify the with-SSH and HTTP-only outputs are exactly that object and contain no token
- [x] 3.5 Delete `ctx describe`, `ctx current`, `config view` and the `config` route, and verify `hactl ctx` help lists exactly `list`, `use`, `set`, `delete`, `token-set` and `verify`, and `hactl config view` fails with `usage_error`

## 4. Docs and integration

- [x] 4.1 Update `README.md` (command table, context shape, the `/config` requirement for SSH add-ons, the Settings section without `config view`), and verify the README tests pass
- [x] 4.2 Update the end-to-end test to the new commands and outputs, and verify `npm run check` passes

## Workflow follow-up

- Rewrite the `mogersdorf` entry in `contexts.json` to the new shape after this lands, then run `hactl ctx verify`.
- Archive the change after review.
