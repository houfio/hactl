# Proposal

## Why

Redaction hides credentials the instance holds from everything hactl prints. It is hygiene, not a security boundary: any token that can run `call` or `apply` can already read or exfiltrate those values. Meanwhile it costs 15 requirements, an extra state fetch in several read commands, and it blocks deployable exports, so an automation with a webhook trigger can never be kept in a Git workspace. Only hactl's own token, which hactl itself introduces and which grants full control, still needs protecting.

## What Changes

- **BREAKING** Remove all redaction of instance data: states, attributes, configs, log lines, traces, logbook and history entries, template results, error messages and files hactl writes print HA's values unchanged.
- **BREAKING** `REDACTED` is no longer a placeholder: input holding it is not refused, and deployable exports no longer refuse credential-like content.
- Keep one rule: the literal token of the active context is replaced by `REDACTED` wherever it appears in anything hactl prints or writes.
- `template`, `traces`, `logbook`, `history` and `watch` no longer read every state first to collect secret values.
- `watch --until` and `get entities --state` compare against HA's actual state.
- Retire the `redaction` capability; the token rule moves into `contexts`, next to the other token guarantees.
- Consolidate the requirements of the specs this change touches (`logs`, `templates`, `traces`, `logbook`, `watch`) into fewer, broader ones; details stay documented in `--help`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `redaction`: every requirement removed; the capability is retired.
- `contexts`: "Tokens are never exposed" also covers scrubbing the active token from instance output.
- `watch`: `--event` output and `--until` no longer depend on redaction; the stopping-condition requirements merge into one.
- `resources`: `--state` matches HA's actual state.
- `services`: `--response` output is printed unchanged.
- `logs`: lines are no longer redacted; seven requirements consolidate into three.
- `history`: entries are no longer redacted.
- `cli`: help no longer documents redaction limits.
- `templates`, `traces`, `logbook`: their output paths change (no secret-value prefetch), and their requirements consolidate (6 to 3, 5 to 3, 5 to 3) without other behavior change.

## Impact

- Code: `src/redact.ts` shrinks to a token scrub; the 40 modules importing it, the placeholder checks in `apply`, the export refusals in `sync` and `components`, and the secret-value prefetch in `template`, `traces`, `logbook`, `history` and `watch`.
- Tests: `tests/redact.test.ts` and redaction scenarios across command tests.
- Output: users and agents see real credential values from the instance; Git workspaces may hold webhook IDs and similar values.
- First of five ordered changes (`remove-redaction`, `unify-writes-under-apply`, `trim-read-commands`, `sync-as-apply-wrapper`, `simplify-call`).
