# Design

## Context

Apply plans every write with `planApply` (read live, `prepare`, reference check, the kind's `write.check`), then either prints `previewPlan` or runs `commitPlan`. `sync push` plans every item the same way and runs its preflight refusals (conflicts, then references) before the first write. Automations, scripts and scenes share one write spec in `src/kinds/editor.ts`, which writes with `POST /api/config/<kind>/config/<id>`. HA validates that body before storing it and answers HTTP 400 with `{ "message": "Message malformed: ...", "errors": [...] }`; `getJson` drops the body and reports only the status.

HA has no endpoint that validates a whole automation or script without storing it. The WebSocket command `validate_config` validates `triggers`, `conditions` and `actions` blocks with the same functions the editor POST uses and answers per block `{ valid, error, errors }`, where `errors` lists `{ message, path, ... }` with paths inside the submitted block.

## Goals / Non-Goals

**Goals:**
- Catch in the plan, for dry runs and before any write, the step-level mistakes HA would reject.
- Never lose HA's explanation of a refused HTTP request.

**Non-Goals:**
- Validating top-level keys (`alias`, `mode`, unknown keys), blueprint instances or scenes before writing: HA offers no dry validation for them. Their refusals still stop a push midway, now with HA's message.
- A local copy of HA's schema.

## Decisions

- **HA's `validate_config`, not a local schema.** It is HA's own validator, so results match what the POST will say and follow HA upgrades. Alternatives: a bundled schema (drifts from HA, large); POST to a scratch ID then delete (writes, creates entities, fires reloads).
- **Write hook.** `KindWrite` gains an optional `validate(env, id, desired)` returning `{ path, message }[]`; only the editor write spec in `src/kinds/editor.ts` implements it, for `automation` and `script`. `planApply` calls it whenever `desired` is defined and stores the result on the plan as `errors` (undefined for kinds without the hook, so `previewPlan` omits the field via `compact`). Validating no-ops too keeps the plan uniform; only writes refuse.
- **Block mapping.** Automation: `triggers`/`trigger` → `triggers`, `conditions`/`condition` → `conditions`, `actions`/`action` → `actions`, using whichever key the file has (both present is left for HA's POST to reject). Script: `sequence` → `actions`. All present blocks go in one request. A missing or non-list block is sent as written; HA reports it.
- **Paths in file form.** Each HA path is rendered after the file's own key in the existing path syntax (`actions[0].repeat.alias`, `sequence[2].choose[0]`), integers as `[n]`, strings as `.key`. A block with `valid: false` but no `errors` entries yields one `{ path: <key>, message: error }`. Verified on HA 2026.12: `errors[].path` is relative to the submitted block, so the file key is simply prepended.
- **Refusal.** `applyItem` refuses with `config_invalid` before the reference check: `<kind> "<id>" is invalid: <path>: <message>` plus `(and N more)`, hint pointing to `--dry-run`. Push runs it with its other preflight checks, after conflicts and before references, and stops at the first invalid item with the same error as apply. No override flag: HA would reject the write anyway.
- **`config_invalid` reused.** It already means "HA says this configuration is invalid"; its description widens to cover automation and script configs. Alternative: a new code; rejected as two codes for the same caller action (fix the YAML).
- **HA's message in HTTP errors.** `getJson`'s default error reads the failed response's body and, when it is JSON with a string `message`, appends `: <message>` to `<METHOD> <path> returned HTTP <status>`. The editor write spec's 404/405 detection stops anchoring on the end of the message. Structured `errors` from the POST are not printed separately: the message already lists them.

## Risks / Trade-offs

- [Validation adds one WebSocket request per automation or script per plan] → Sent once per item in the existing planning loop; push already does several reads per item.
- [A HA release changes `validate_config`'s answer shape] → The answer is parsed with an arktype schema; a mismatch fails as `ha_error` naming the command, like other reads.
- [`validate_config` and the POST disagree] → Both call the same block validators in HA; the POST message still reaches the user if they do.

## Migration Plan

None.
