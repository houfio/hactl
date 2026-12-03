# Design

## Context

- `src/ws.ts` can send a command that answers with events (`stream`). A reply not received in time is `unreachable`, except for service calls.
- `src/redact.ts` has `redactData` for structured data, `redactText` for free text and `redactState` for secret states. Its key and state rules need to know where a value came from, which rendered text does not say.
- Observed on Home Assistant for `render_template` with `report_errors` and `timeout`:
  - The result is a parsed value: string, number, boolean, list or object. JSON text comes back as its value.
  - It arrives as an event after the command's result.
  - An undefined variable gives `WARNING` events and still a result. The same warning repeats, and some arrive before the command's result.
  - A syntax error, a failing filter, an attribute of an undefined variable and strict mode give `ERROR` events and no result.
- From Home Assistant's source: the command does not require an admin, and a render over `timeout` answers with an error saying it exceeded the maximum execution time. Templates run in a sandbox without service calls.

## Goals / Non-Goals

**Goals:** try a template as written for the configuration; make silent mistakes visible; one read-only command; no secret printed by a template that plainly reads it.

**Non-Goals:** a flag for template variables (`{% set %}` covers it), a file flag, a strict flag, live re-rendering, and stopping a template written to disguise a secret.

## Decisions

**The `render_template` WebSocket command over `POST /api/template`.** It reports warnings, limits render time and needs no admin. The REST endpoint is simpler but drops warnings.

**The first result or `ERROR` event decides.** A result event is success; an `ERROR` event, even one arriving before the command's result, is failure with its message. `WARNING` messages are collected from the start, deduplicated and written to standard error. The session is closed afterwards, so no later renders arrive.

**Warnings do not fail the command.** HA renders such a template in an automation too. A strict flag can follow if needed.

**Strings print as text, other values as JSON.** This follows what HA returns. Wrapping strings in JSON would force every caller to unwrap them.

**`-` for standard input.** Multi-line templates and files are awkward as an argument. Shell redirection covers files, so there is no file flag.

**Collect secrets from the states, then replace them.** `get_states` on the same session first. Collect each state `redactState` hides, and each string or number `redactData` would hide in the attributes. Replace them, longest first, in every string and number of the result, in warnings and in errors, then apply `redactData` to lists and objects and `redactText` to text. Alternatives: rely on `redactText` alone, which prints a bare password; refuse templates naming secret entities, which is trivial to get around and blocks harmless use.

**Short values only as the whole value.** Replacing a 1 to 3 character value everywhere would mangle unrelated text.

**`timeout` for a slow render.** Pass HA a 5-second limit, below the 10-second reply timeout, so HA reports it. A reply that still does not come is also `timeout`.

## Risks / Trade-offs

- [A template can slice, encode or reorder a secret past the replacement] → Redaction guards against accidents, not intent. Say so in `--help`; anyone allowing the command for an agent accepts this.
- [A secret the states do not hold and that has no name or shape is printed] → Documented in `--help`.
- [A common word used as a password is hidden everywhere, ids included] → Accepted: hiding too much is the safer error.
- [An expensive template can still slow Home Assistant for a while] → Say so in `--help`.
- [Every run reads all states] → One request; accepted.
- [A future Home Assistant could require an admin] → It would fail as `ha_error` with HA's message.
