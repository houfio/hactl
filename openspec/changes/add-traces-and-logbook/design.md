# Design

## Context

- `src/ws.ts` sends commands and streams events over one session. A reply not received in 10 seconds is `unreachable`, except `call_service` and `render_template`, which are `timeout`.
- `src/redact.ts` has `redactData` for structured data, `redactText` for free text, `redactState` for secret states, and `collectSecrets`/`hideSecrets`, which `template` uses to replace secret values found in the current states.
- `checkTargets` in `src/commands/service.ts` already fails with `not_found` for unknown entity and device ids, using `get_states`, the entity registry and the device registry.
- From Home Assistant's source:
  - `trace/list` takes `domain` and optional `item_id` and returns short traces: `run_id`, `state`, `script_execution`, `timestamp.start`/`finish`, `last_step`, `error`, `trigger` (automations) and `not_triggered`. Run traces come first, then not-triggered ones, each oldest first. An unknown `item_id` returns `[]`.
  - `trace/get` takes `domain`, `item_id` and `run_id`. It returns the short trace plus `trace` (path → list of steps), `config`, `blueprint_inputs` and `context` (`id`, `parent_id`, `user_id`). An unknown run fails with HA code `not_found`.
  - A step has `path`, `timestamp`, and optionally `changed_variables`, `error`, `template_errors`, `result` and `child_id` (`domain`, `item_id`, `run_id`).
  - All `trace/*` commands require an admin.
  - The trace `item_id` is the entity's `unique_id`: the automation's configured `id`, or the script's key. An automation without an `id` has no `unique_id`, no registry entry and no stored traces.
  - `logbook/get_events` takes `start_time`, optional `end_time`, `entity_ids`, `device_ids` and `context_id`. It does not require an admin. Entries have `when` (epoch seconds), `name`, `message`, `entity_id`, `state`, `domain`, `source`, `context_id`, and `context_*` fields describing the cause. Newer versions add `item_id`/`run_id` to automation and script starts. Entities HA considers continuous, such as sensors with a unit, are filtered out.
  - `config/entity_registry/list` includes `unique_id`.

## Goals / Non-Goals

**Goals:** answer "why did this run or not, and what did it do?" and "what changed this, and when?" with read-only commands; link a trace run to its logbook entries through the context id, and a step to the script run it started; keep output small enough for an agent.

**Non-Goals:**
- History of state values over time (`history/history_during_period`).
- `logbook --follow`.
- Listing traces across all automations at once.
- `trace/contexts` lookups.
- The automation configuration inside a trace.
- `logbook/get_action_calls`.
- Debugging breakpoints, which need `trace/debug/*` and change running scripts.

## Decisions

**Entity ids in, `unique_id` underneath.** Users and `hactl get` know `automation.hall_light`, not its configured `id`. Resolve the id through the entity registry's `unique_id`, and map each step's `child_id` back to an entity id the same way. If no entity has that `unique_id`, fall back to `<domain>.<item_id>`. Alternative: take the configured id directly. That breaks the link with every other command, and `child_id` would need another lookup anyway.

**Missing entity versus missing id.** The entity is in neither the states nor the registry: `not_found` naming it. It is in the states but has no registry entry: `not_found` saying HA keeps no traces for it, with a hint to give it an `id`. This avoids a silent `[]` that would read as "never ran".

**Condensed run, not HA's raw trace.** HA's trace is a map from path to steps, so the order things happened in is lost. Flatten every step and sort by `timestamp`, keeping HA's path order for equal times. Rename to camelCase as elsewhere (`lastStep`, `templateErrors`, `notTriggered`), print `script_execution` as `execution` and `context.id` as `context`, and drop `config` and `blueprint_inputs`. Drop `this` from changed variables: it is the automation's own full state, repeated on every run. Keep `trigger`, which is the main answer to "why".

**`last` as a run id.** HA run ids are 32 hex characters, so `last` cannot collide with one. It saves a round trip for the most common question. It is resolved with `trace/list` on the same session, taking the run with the latest `start`.

**Run lists sorted by start time, oldest first.** HA groups not-triggered runs after the real ones. Sorting by `start` makes the order match `logs` and `logbook` and puts the newest run last.

**Admin refusals become `ha_error`, as in `logs`.** A `trace/*` command refused with HA code `unauthorized` fails with `ha_error` saying traces need an admin user's token. The token was accepted at auth, so `unauthorized` would wrongly suggest replacing it.

**Logbook output.** `when` becomes `time` (ISO 8601 UTC, via `toISOString`). `entity_id` becomes `entity`, `context_id` becomes `context`, and `run_id` becomes `run` when present. All `context_*` fields go into `cause`, with `context_domain` and `context_service` joined into `service` and `context_user_id` as `user`. Fields without a value are left out, as everywhere. Entries are printed in HA's order, which is oldest first, and sorted by `time` as a safeguard.

**Time window parsing in hactl, sent to HA as UTC.** HA reads a time without an offset in the instance's time zone, which can differ from the user's. hactl parses `--since`/`--until` itself:
- `<n>s|m|h|d` is that long before now.
- `YYYY-MM-DD` is local midnight, built from its parts; `Date.parse` would read it as UTC.
- `YYYY-MM-DDTHH:MM[:SS[.fff]]` with an optional `Z` or `±HH:MM` goes through `Date.parse`, which reads a time without an offset as local time.
- A date that does not survive a round trip, such as February 31, is rejected.
- Times are sent as `toISOString()`.
- `HactlContext` gets `now()` so tests control the clock. Tests set `TZ` for local-time cases.

Alternative: pass the text through to HA. That makes "local" mean the instance's time zone and moves parse errors to after the connection opens.

**Unknown filters checked before the query.** `--entity` and `--device` reuse `checkTargets`, so a typo fails as it does for `call`, instead of returning `[]`.

**`timeout` for trace and logbook commands.** `src/ws.ts` gets one set of commands whose missing reply means "HA is still working": `call_service`, `render_template`, `trace/list`, `trace/get` and `logbook/get_events`. Only the call keeps its "may still be running" hint. `logbook` catches `TimeoutError` and adds a hint to narrow the window or filter. Alternative: a longer timeout for the logbook. That just delays the same failure, and the 10-second rule is shared by every command.

**Redaction of traces, in order:**
1. Read `get_states` on the same session first, then collect secret values with `collectSecrets`. If this fails, nothing is printed.
2. In each step's `result.params.service_data`, hide a `code` key.
3. Hide the state of every object with string `entity_id` and `state` and object `attributes`, using `redactState`. Trigger `from_state`/`to_state` and `this` look like this.
4. Replace known secret values with `hideSecrets`.
5. Apply `redactText` to `error` and each of `templateErrors`, at run and step level.
6. Apply `redactData` with the token to the whole output.

The state-object rule lives in `src/redact.ts` as its own function, used only by traces, so `get`, `call` and `query` output does not change in this change.

**Redaction of the logbook:**
1. Read `get_states`, which `checkTargets` needs anyway.
2. Hide an entry's `state` with `redactState(entity, state, currentAttributes)`, and `cause.state` the same way with `cause.entity`. The logbook carries no attributes, so the current ones decide. This also hides earlier values of a password helper that differ from its current value.
3. Replace known secret values with `hideSecrets`.
4. Apply `redactText` to `message` and `cause.message`, and `redactData` with the token to the whole output.

**No new error codes.** The `timeout` meaning in `src/errors.ts` widens to cover trace and logbook requests, and `not_found` adds "trace run".

## Risks / Trade-offs

- [The logbook judges a state secret by the entity's current attributes, so a helper that was a password field and no longer is shows its old values] → Accepted: rare, and the alternative is reading attribute history.
- [Large `repeat` or `for_each` runs make long `steps` lists] → HA caps stored steps per path. The output is printed as is, and `lastStep` in the list form gives a quick summary.
- [`changed_variables` can hold large `trigger` objects with full state objects] → Kept, since they answer "why". Their states are redacted as entity states.
- [A secret without a recognizable name or shape, not held in any current state, is printed, such as a literal password written in an automation] → Documented in both `--help` texts, as for templates.
- [A wide unfiltered logbook window can take HA longer than 10 seconds] → `timeout` with a hint. The default window is one hour.
- [Field names of HA's logbook and trace output may change] → Only the fields listed in Context are read. Each is optional apart from `run_id`, `timestamp.start`, `state`, `path` and `when`, so a new HA version mostly loses fields instead of failing.
- [That changed variables always include `this` is inferred from HA's source, not yet observed] → Verified against a local instance in the tasks. If it is absent, dropping it does nothing.
- [Overlap with `add-env-token` in `src/ws.ts`] → Different functions and requirements. Whichever lands second rebases.
