# Proposal

## Why

Troubleshooting a broken device, failed integration or invalid YAML configuration currently forces a person or AI agent to manually stitch together entity states, device registries, integration errors, Repairs issues and Core logs across separate commands — and `hactl` cannot yet read config entries, read Repairs issues, or check HA's YAML configuration before reloading or restarting. Adding `get integrations`, `get repairs`, `check`, and a one-shot `diagnose` triage bundle turns multi-turn debugging and pre-reload validation into single read-only calls.

This proposal supersedes and folds in `add-check`.

## What Changes

- New `hactl get integrations [id]`: lists HA config entries (`--domain`, `--status`, `--limit`, `--count`) or shows one entry's full status, error reason and capabilities, redacted.
- New `hactl get repairs [id]`: lists active HA Repairs issues (`--domain`, `--severity`, `--limit`, `--count`) or shows one issue, redacted.
- New `hactl check`: asks the instance to check its YAML configuration as it would load it on restart, and prints `{ "valid": true }` (adding HA's `warnings` when present). An invalid configuration fails with the new stable error code `config_invalid` carrying HA's redacted errors and empty stdout, so `hactl check && hactl call homeassistant.reload_all --wait 0` works. Requires an admin token (non-admin refusal fails with `ha_error`, not `unauthorized`) and the `config` integration, with a 60-second `timeout`. `check --help` explains how to apply a valid configuration with `hactl call` (`homeassistant.reload_all`, `<domain>.reload`, `homeassistant.restart`).
- New `hactl diagnose [entity-id]`: one-shot read-only troubleshooting bundle (also accepts `--device <id>` or `--integration <domain>`, or no target for instance-wide triage) combining entity/device state, config entry health, matching Repairs issues, related resources and recent integration log lines in one redacted JSON response, degrading gracefully via `unavailable` (e.g. `unavailable: ["logs"]`) when a sub-read is refused or unsupported.
- All four commands only read, so they can be allowed for an agent without allowing `call`. Root `--help` and `get --help` document them.

## Capabilities

### New Capabilities
- `diagnostics`: integration health (`get integrations`), Repairs issues (`get repairs`), YAML configuration validation (`check`), and one-shot runtime troubleshooting bundles (`diagnose`).

### Modified Capabilities
- `resources`: add `integrations` and `repairs` to `hactl get` help.
- `queries`: list `check` and `diagnose` among the read-only commands in root `--help`.
- `redaction`: cover `get integrations`, `get repairs`, `diagnose`, and configuration check errors and warnings under the shared redaction guarantee.
- `connections`: a configuration check refused to a token HA otherwise accepts is not a rejected token (`unauthorized`).

## Impact

- New commands: `src/commands/get/integrations.ts`, `src/commands/get/repairs.ts`, `src/commands/check.ts`, `src/commands/diagnose.ts`, wired in `src/commands/get/index.ts` and `src/app.ts`.
- `src/ha.ts` (`getJson` generalized with method and per-request timeout), `src/errors.ts` (new `config_invalid` code and wider `timeout` meaning), `src/resources.ts`, Core log reader reuse from `src/commands/logs.ts`, and README.
- Home Assistant: `GET /api/config`, `POST /api/config/core/check_config`, `config_entries/get`, `repairs/list_issues`, `search/related`.
- No SSH, no new dependencies.
