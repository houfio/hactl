# Design

## Context

- `src/ha.ts` has `getJson`, used only for `GET /api/config`. It sends the token as a bearer header, refuses redirects, has a fixed 10-second timeout, and maps 401 to `unauthorized`.
- `hactl logs` already gets past one ambiguity: once `/api/config` accepted the token, a 401 on a later request means the user is not an admin.
- From Home Assistant's source:
  - `POST /api/config/core/check_config` belongs to the `config` integration and needs an admin (401 otherwise). It answers `{ result: "valid" | "invalid", errors: string | null, warnings: string | null }`. Errors and warnings are each one text, one message per line, and a message can span several lines.
  - The check validates the YAML configuration from disk, with includes, packages and `!secret`, as a restart would load it. UI-managed config entries are not part of it.
  - `homeassistant.reload_all` and `homeassistant.restart` run the same check first and refuse an invalid configuration with an error carrying it. `<domain>.reload` does not; for example `automation.reload` skips invalid automations and logs them.
- There is no WebSocket command for the check.

## Goals / Non-Goals

**Goals:** one read-only command a script can chain before applying; HA's own messages, unchanged apart from redaction; a clear error for a non-admin token and for an instance without the `config` integration.

**Non-Goals:**
- A reload or restart command, or a flag that applies the configuration. `call` stays the only command that can change the instance, and the help points to it.
- Checking a configuration file from this machine, or over SSH.
- Parsing HA's error text into a structure.
- Checking anything set up in the UI.

## Decisions

**REST, after `GET /api/config`.** This is the only interface HA offers for the check. Fetching `/api/config` first tests the token, so a 401 from the check can only mean a non-admin token (as for logs). It also gives the loaded components, so a missing `config` integration gets a clear error instead of a bare 404. Alternative: ask `auth/current_user` over WebSocket for `is_admin`, which costs a second connection for the same answer.

**Generalize `getJson` instead of adding a second fetch path.** It gains a method and a timeout, and keeps the bearer header, `redirect: 'error'`, the error mapping and the JSON parsing. The caller handles a 401 from the check itself, since `getJson` would report it as a rejected token. Keeping one function keeps one place that guarantees the token only goes to the context's URL.

**Invalid is a failure, not an output.** `config_invalid` with exit code 1 and nothing on standard output, as with every other failure, so `hactl check && hactl call homeassistant.reload_all` works. The message is `the configuration is not valid:` followed by HA's error text on the next lines; the hint says to fix the errors and run `hactl check` again. Alternative: exit 0 with `{ "valid": false, "errors" }`. It would be easier to parse, but every script would have to read the output to act on it.

**Warnings only on success, as HA's text.** `{ "valid": true, "warnings": "<text>" }`, with `warnings` left out when HA sends `null` or an empty string. On failure only the errors are shown: standard error has to start with the code, and the warnings come back after the errors are fixed. The text is not split into a list, because a message can span lines and splitting would break it up.

**60-second timeout, reported as `timeout`.** The check loads the schema of every configured integration, which can take well over 10 seconds on small hardware. A slow check is not a lost instance, so it is `timeout`, not `unreachable`. `/api/config` keeps 10 seconds.

**Redaction with `redactText`.** Errors and warnings are free text from the instance. HA can quote configuration lines, including values that `!secret` pulled in.

**Help explains how to apply.** `homeassistant.reload_all` (checks again and refuses an invalid configuration), `<domain>.reload` such as `automation.reload` (no check), and `homeassistant.restart` (checks again; `call` fails with `timeout` as the restart drops the connection). The examples use `--wait 0` for `reload_all`, as a reload changes the state of many entities.

## Risks / Trade-offs

- [The `add-env-token` change modifies the same `connections` requirement, "Rejected token"] → The delta here is written against the current main spec. Whichever change is archived second must merge both edits into that requirement.
- [A secret HA quotes in an error, without a recognizable name or shape, is printed] → Documented in `--help`, as for logs.
- [HA might move the check or change its answer] → A missing endpoint fails as `ha_error` with the HTTP status, and an unexpected body fails as not answering like HA.
- [A valid check does not guarantee a working reload] → The check covers YAML, not what an integration does when it sets up. Say in the help that the check covers YAML only.
