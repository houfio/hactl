# Design

## Context

`hactl` reads over WebSocket (`src/ws.ts`, `readHa`), whose `send` takes only a command type, and over REST for `/api/config` (`src/ha.ts`). Commands resolve the active context and token with `resolveActiveContext` and take `fetch`, `connect` and the keychain from the injected `HactlContext`, which tests fake. See `proposal.md` for why, and the `services`, `resources` and `connections` delta specs for the required behavior.

## Goals / Non-Goals

**Goals:**
- `call` and `get services` reuse the existing transports and error mapping.
- Parsing the service id and building the service data are pure functions, testable without HA.

**Non-Goals:**
- Printing both the changed states and the response data of one call.
- Validating `--data` against the service's fields; HA does that.

## Decisions

### `call` over WebSocket

The command subscribes to `state_changed`, then sends `call_service`, so no change can slip between the two. REST was tried first: its reply lists only the states already updated when HA answers, which can be nothing, as some devices report only after it. Over WebSocket HA also says why it rejected a field (`not a valid option at 'bogus'`), where REST sends a bare 400.

`HaSession.send` takes the command's parameters, and `subscribe(eventType, listener)` delivers events. `src/ha.ts` stays as it was.

### Which changes are reported

Events are buffered until the reply gives the call's `context.id`. A change counts when its context id is that one, or its entity is targeted; the latest state per entity wins, and a removed entity is skipped.

The context id alone is not enough: HA stamps it on an entity for only 5 seconds (`CONTEXT_RECENT_TIME_SECONDS`), so a longer `--wait` would miss slow devices. Before the call, `hactl` therefore sends the target keys of the service data (`entity_id`, `area_id`, `device_id`, `floor_id`, `label_id`) to HA's `extract_from_target`, which returns the entities they cover. Targeted entities are those in `entity_id` plus the returned ones in the service's domain, or all returned ones for `homeassistant.*`. The domain filter matters: an area also holds other things, such as speakers and button events, whose changes are not the call's.

`extract_from_target` returns a group or scene but not what is in it, so the members listed in a targeted entity's `entity_id` attribute (read with `get_states` before the call) are targeted too, whatever their domain, and so are their members. Both lookups are skipped without targets, with `--wait 0` and with `--response`.

- Alternative considered: expanding areas and devices from the registries. It would repeat HA's own target rules.

### How long to wait

After the reply, `hactl` waits the whole `--wait` time (default 2 seconds) and then prints. `--wait 0` prints what had arrived by the reply. HA has no signal for "devices are done", so this is a time window. It has no maximum: targeted entities are matched by id, so waiting past HA's 5 seconds still finds a slow cover.

- Alternative considered: stopping once 500 ms pass without a change. With a 1-second and an 8-second light it would stop after the first, whatever `--wait` said.
- Alternative considered: a 5-second maximum. It would cut off exactly the devices `--wait` is for.

- Alternative considered: a `--no-wait` flag and a fixed window. Slow devices need a longer one, and one number covers both.
- Alternative considered: a setting in the config files. How long to wait depends on the call, not the folder or context.

### Response data behind `--response`

`--response` sets `return_response` on `call_service` and prints the reply's `response` as is; its shape belongs to the service. It neither subscribes nor waits, and giving `--wait` with it is a `usage_error`.

- Alternative considered: detect from `get_services` that a service requires a response. It costs a lookup on every call and makes the output shape depend on the service rather than on what was typed.

### Request body

`buildServiceData(flags)` starts from the parsed `--data` object and sets `entity_id`, `area_id` and `device_id` to the flag's array when that flag was given, so a flag replaces the same key from `--data`. A lone `--entity all` becomes the string `all`, as HA rejects it in a list; no entity id can clash, since ids contain a dot. Flags are `kind: 'parsed'` with `variadic: true`. `--data` is parsed with `JSON.parse` and must be a plain object, else `usage_error`.

### Mapping a rejected call

HA's error says what went wrong, so the session keeps its `code` and `translation_key` on the error it raises. Observed on a local HA 2026.11.3:

| `code` / `translation_key` | Result |
| --- | --- |
| `not_found` / `service_not_found` | `not_found` naming the service |
| `service_validation_error` / `service_lacks_response_request` | `ha_error` with a hint to add `--response` |
| `invalid_format` (a rejected field or value) | `ha_error` with a hint naming `hactl get services <id>` |
| anything else | `ha_error` |

`ha_error` carries HA's message, which names the bad field. No further request is made.

- Alternative considered: listing the service's fields in the hint. It needs `get_services` after the failure, and a session that survives a rejected command, to repeat what one `get services` call shows with types and limits.

### Services shape

`toServices(services)` flattens `{ domain: { service: { name, description, fields, target } } }` into `{ id: 'domain.service', name, description, target?, fields }`, `fields` an array sorted by `id` with `{ id, name, description, required, example, selector }`. The list command picks `id`, `name` and `description`. `target: true` is set when HA reports a `target` for the service. HA's `response: { optional }` becomes `response: 'optional' | 'required'`, left out when absent. `selector` is HA's object, passed through unchanged. An entry of HA's `fields` that has its own `fields` is a section, a UI grouping whose fields are still sent flat in the call data: its fields join the list and the section itself is dropped. `--domain` filters on the `id` prefix, as `get entities --domain` does.

## Risks / Trade-offs

- [A change later than the window, or a passing state such as a cover's `opening`, is what gets printed] → documented; a longer `--wait` helps, and `hactl get entities` reads the current state.
- [HA stamps the call's context on an entity for only about 5 seconds, from memory of its source] → targeted entities still count by their entity id. The 5 seconds run from when HA commands the entity, not from the call, so a script switching something late is still caught within `--wait`; what is missed is any other untargeted entity that reports more than 5 seconds after being commanded.
- [Every call waits the whole window, even once all has changed] → accepted for predictability; `--wait 0` skips it.
- [A group or scene without an `entity_id` attribute is not expanded, which includes an unavailable group] → its members count only while they carry the call's context id.
- [A script called as `script.<name>` blocks until it ends, so one running over 10 seconds fails with `unreachable`] → follows the existing timeout rule; `script.turn_on` returns at once.
- [Entity ids that do not exist are silently ignored by HA] → documented in the spec; `[]` is printed.
- [`--response` drops the changed states] → accepted; a caller after response data rarely needs them, and `hactl get entities` reads states.
