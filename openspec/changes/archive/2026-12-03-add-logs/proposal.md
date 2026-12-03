# Proposal

## Why

`hactl` can change a Home Assistant instance but cannot show what went wrong afterwards: reading logs needs another tool. Logs are also free text full of credentials, and today's redaction only covers attributes, changed attributes and response data, in a narrow way.

## What Changes

- New `hactl logs [source]`: prints the Core log, or with a source the Supervisor's or an app's log, as plain text.
- `--follow` keeps printing new lines until interrupted. It has no short form.
- `--lines` limits how much existing log is printed; `--integration` limits the Core log to one integration.
- The Core log needs no SSH, Supervisor or configuration change. Other sources need Supervisor.
- One redaction rule set for everything that comes from the instance: all printed data, log lines and error messages. It covers more credential names, credentials inside URLs and text, secret entity states and hactl's own token.
- **BREAKING**: some values printed today are now `REDACTED`.
- **BREAKING**: a context `url` containing a user name or password is rejected.

## Capabilities

### New Capabilities
- `logs`: reading and following the logs of an instance.
- `redaction`: which credentials never appear in output.

### Modified Capabilities
- `resources`: its redaction requirement moves to `redaction`.
- `services`: its redaction requirement moves to `redaction`.
- `contexts`: a `url` must not hold credentials; a lost followed log keeps its output.
- `connections`: a log refused to a non-admin is not a rejected token; a lost followed log keeps its output.

## Impact

- `src/redact.ts`, and every place that prints instance data or an error carrying its text.
- `src/ws.ts` (command subscriptions, keep-alive), a streaming HTTP read, a new `src/commands/logs.ts`, `src/app.ts`, `src/errors.ts`, `src/contexts.ts`.
- Home Assistant: the `system_log/subscribe_raw` WebSocket command and the `/api/hassio/.../logs` endpoints. The token must belong to an admin.
- No new dependencies.
