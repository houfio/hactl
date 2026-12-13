# Tasks

## 1. HA's answers

- [x] 1.1 On the local test instance, send `validate_config` with an `actions` block that puts `alias` inside `repeat`, and POST the same automation to the editor API; record whether HA's `errors[].path` starts with the block key and what the 400 body holds, and fix the path-rendering decision in design.md if it differs

## 2. HA's message in HTTP errors

- [x] 2.1 Make `getJson`'s default error append a JSON body's string `message` after `returned HTTP <status>`, and stop the editor write spec's 404/405 check anchoring on the message end; add a test in `tests/connections.test.ts` for "Refusal with HA's message" and one that a 404/405 editor write still carries the editor hint

## 3. Validation in the plan

- [x] 3.1 Add the `validate_config` answer schema and an optional `validate` hook on `KindWrite`; implement it in the editor write spec in `src/kinds/editor.ts` for automations (singular and plural keys) and scripts (`sequence`), rendering paths in file form; teach `FakeHa` in `tests/helpers.ts` to answer `validate_config` from a per-test list of problems
- [x] 3.2 Store the problems on `ApplyPlan`, print them as `errors` in `previewPlan`, and refuse a non-dry apply with `config_invalid` (first problem plus count) before the reference check; widen the `config_invalid` description; verify "Preview an invalid automation", "Invalid action", "Valid script" and "Singular automation keys" in `tests/apply.test.ts`, and that scenes and helpers previews have no `errors`
- [x] 3.3 Update `hactl apply` help for `errors`, validation and `config_invalid`; verify with a help test

## 4. Push

- [x] 4.1 Refuse in push preflight, after conflicts and before references, with apply's `config_invalid` error for the first invalid item; verify in `tests/git-sync.test.ts` that a push of two helper changes plus an invalid automation fails with `config_invalid`, writes nothing and leaves the lock unchanged, and that `sync push --dry-run` shows the automation's `errors`
- [x] 4.2 Update `hactl sync push` help and the README sync section for `errors` and the new preflight check; run `npm run check`

## 5. Instance check

- [x] 5.1 On the local test instance: a workspace with two helper changes and an automation with `alias` inside `repeat` shows the problem in `sync push --dry-run`, and `sync push` fails with `config_invalid` and writes nothing; an invalid scene's apply fails with `ha_error` carrying HA's `Message malformed` text

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
