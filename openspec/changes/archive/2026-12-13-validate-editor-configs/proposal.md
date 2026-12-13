# Proposal

## Why

`apply --dry-run` and `sync push --dry-run` only check references, so an automation or script that Home Assistant will reject (a key in the wrong block, an unknown option) previews with `issues: []`. The write then fails with a bare `POST ... returned HTTP 400`, without HA's explanation, and a push stops there after earlier operations were already applied.

## What Changes

- Before writing an automation or script, apply validates its triggers, conditions and actions (a script's sequence) with Home Assistant's own validator, without writing anything.
- The dry-run preview of an automation or script gains `errors`: one `{ path, message }` per problem HA reports, with `path` in the file's own path syntax. `[]` when HA accepts it.
- A non-dry apply with errors fails with `config_invalid` naming the first error and writes nothing. It cannot be overridden.
- As one of apply's pre-write checks, validation also runs in `sync push`'s preflight, so a push with an invalid automation or script fails with `config_invalid` before its first write, and `sync push --dry-run` shows `errors` as `apply --dry-run` does.
- Any HA HTTP refusal that carries a message (such as `Message malformed: ...`) includes that message in the `ha_error`, as the connections spec already requires.
- **BREAKING** `config_invalid` now also means "Home Assistant rejected an automation or script config", not only the YAML configuration check.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `apply`: dry-run preview gains `errors`; new requirement for validating automations and scripts before writing.
- `connections`: scenario for an HTTP refusal whose body carries HA's message.
- `git-sync`: push preview gains `errors`; push's pre-write checks include config validation.

## Impact

- Code: `src/kinds/editor.ts` (validation in the editor kinds' write spec), `src/apply/apply.ts` and `src/apply/types.ts` (plan and preview), `src/commands/sync.ts` (preflight), `src/ha/http.ts` (HA's message in HTTP errors), `src/cli/errors.ts` (`config_invalid` description), `apply` and `sync push` help, README.
- One extra WebSocket `validate_config` request per automation or script create or update; no new dependencies.
- Scenes, helpers, dashboards and other kinds are not validated before writing; their refusals only gain HA's message.
