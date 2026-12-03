# Design

## Context

- `src/redact.ts` hides values under a few key names and two URL parameters; only entity attributes, changed attributes and response data pass through it.
- `src/ws.ts` sends commands and subscribes to events with `subscribe_events`; each reply has a 10-second timeout.
- Home Assistant's `system_log/subscribe_raw` (admin only, optional `integration`) answers with a result, then one event holding the tail of the log as an array of lines, then events with new records, which may carry color codes and span lines. HA closes the socket normally when it restarts.
- The tail is 100 lines (up to 5000 with `integration`) and goes back only to HA's last start. Supervisor installs read it from Supervisor, searching the last 50,000 lines with `integration`. A record in a later event is one element even when it spans lines. The `/api/hassio/` proxy allows admins `supervisor/logs[/follow]` and `addons/<slug>/logs[/follow]`, forwarding query parameters. It answers 401 to a user who is not an admin.

## Goals / Non-Goals

**Goals:** one read-only command for logs; one redaction entry point that new commands cannot easily bypass.

**Non-Goals:** structured (JSON) log entries, level or text filtering, reconnecting, logs over SSH or Docker, add-on management, detecting secrets that have neither a name nor a recognizable shape.

## Decisions

**Core log over `system_log/subscribe_raw`.** One path for reading and following, on every install type. Without `--follow`, print the first event and close. Alternatives: `/api/error_log` (absent under Supervisor), `system_log/list` (warnings and errors only), `system_log_event` (needs `fire_event: true`), SSH with `docker logs` (needs SSH).

**Supervisor and app logs over `/api/hassio/`.** Gate on the `hassio` component from `/api/config`, not on the context's `install`. Check a slug against `supervisor/api` `/addons` first, so an unknown one is `not_found`. Limit with `?lines=N` (100 without `--lines`), which Supervisor also applies correctly to `follow`; a `Range` header is passed on unchanged and its count could end a follow. Supervisor returns at least 2, so for `--lines 1` drop the first. Supervisor keeps color codes, so strip them here.

**Stream HTTP with `node:http`/`node:https`.** `fetch` aborts a body that is silent for 300 seconds. The 10-second timeout applies until the response headers; redirects are not followed.

**Refused is not rejected.** Both transports can refuse a valid token that is not an admin's: the WebSocket command with the error code `unauthorized`, the proxy with HTTP 401. `/api/config` is read first for Supervisor sources, so a later 401 means not an admin. Both become `ha_error`.

**Plain text output.** Log records are free text with tracebacks; wrapping them in JSON would add nothing and break streaming. This is the one command that does not print JSON.

**Keep-alive.** While following the Core log, send a WebSocket API `ping` every 30 seconds with the usual reply timeout.

**Two redaction functions in `src/redact.ts`.** `redactData` (keys, URL and shape rules on strings, secret states) and `redactText` (the same string rules plus named values). Both take the context's token. `get` and `call` redact where they print instance data, not in `printJson`, because `ctx` output has a `token` field that is only a status. Errors are redacted once, where `HaError` and remote-tool messages are built. Alternative: redact on receipt in `ws.ts`; rejected because it would alter ids and the values `call` compares.

**Redact lines statefully.** A line redactor remembers an open private key block across lines and events. Split records into lines and strip color codes first, redact the whole tail before applying `--lines`, and in a Supervisor stream hold a partial line until its newline. A tail that starts inside a key block (an end marker with no start) hides the preceding base64 lines.

**Named values only in text.** Applying `name: value` matching to data would mangle service descriptions, so it is limited to logs and errors.

## Risks / Trade-offs

- [A secret without a name or known shape is printed] → Documented in `--help`.
- [Over-redaction hides useful text] → Accepted: hiding too much is the safer error.
- [Reading a large log for `--integration` could take longer than the 10-second reply timeout] → Keep the one timeout for now; it fails with `unreachable`.
- [Supervisor counts journal entries, so one holding several lines can make `--follow` print more existing lines than asked] → Accepted.
- [A dead HTTP stream goes unnoticed, as there is nothing to ping] → Accepted; the user interrupts it.
- [The Supervisor paths rest on Home Assistant's source alone] → Tasks require verifying them on a Supervisor install.
