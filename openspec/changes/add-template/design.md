# Design

## Context

- `src/ha.ts` makes authenticated GETs with a 10-second timeout and no redirects.
- `src/redact.ts` has `redactData` for structured data, `redactText` for free text and `redactState` for secret states. Its key and state rules need to know where a value came from, which rendered text does not say.
- From Home Assistant's source, to be verified: `POST /api/template` with `{"template": ...}` answers with the rendered text, answers 400 with a `message` for a template error, and is limited to admins. Templates run in a sandbox without service calls.

## Goals / Non-Goals

**Goals:** one read-only command; no secret printed by a template that plainly reads it.

**Non-Goals:** template variables, reading the template from a file or standard input, live re-rendering, and stopping a template written to disguise a secret.

## Decisions

**REST over the `render_template` WebSocket command.** One request and one string back. The WebSocket command is a subscription that returns parsed values and reports errors as events. Its render timeout is the one thing lost.

**Plain text output.** A template renders any text. Wrapping it in JSON would force every caller to unwrap it; `to_json` gives JSON where wanted.

**Collect secrets from the states, then replace them.** `GET /api/states` first, which also tells a rejected token (401 there) from a non-admin one (401 only on the POST). Collect each state `redactState` hides, and each string or number `redactData` would hide in the attributes. Replace them, longest first, in the output and error messages, then apply `redactText`. Alternatives: rely on `redactText` alone, which prints a bare password; refuse templates naming secret entities, which is trivial to get around and blocks harmless use.

**Short values only as the whole output.** Replacing a 1 to 3 character value everywhere would mangle unrelated text.

**JSON output gets both passes.** If the result parses as an object or array, run `redactData` on it and print it formatted like other JSON output.

**`timeout` for a slow render.** The request was sent and HA is reachable, as with a service call.

## Risks / Trade-offs

- [A template can slice, encode or reorder a secret past the replacement] → Redaction guards against accidents, not intent. Say so in `--help`; anyone allowing the command for an agent accepts this.
- [A secret the states do not hold and that has no name or shape is printed] → Documented in `--help`.
- [A common word used as a password is hidden everywhere, ids included] → Accepted: hiding too much is the safer error.
- [An expensive template can slow Home Assistant, and giving up does not stop it] → Say so in `--help`.
- [Every run reads all states] → One request; accepted.
- [The REST behaviour rests on Home Assistant's source alone] → Tasks verify it against an instance.
