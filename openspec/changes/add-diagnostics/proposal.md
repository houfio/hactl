# Proposal

## Why

Troubleshooting a broken device, failed integration or invalid YAML config currently forces an AI agent to manually stitch together entity states, device registries, integration errors, Repairs issues and Core logs across separate commands — and `hactl` cannot yet read config entries, Repairs issues, or run HA's configuration check. Adding structured `get integrations`, `get repairs`, `check`, and a one-shot `diagnose` triage bundle turns multi-turn debugging into a single read-only call.

## What Changes

- New `hactl get integrations [id]`: lists HA config entries (`--domain`, `--status`, `--limit`, `--count`) or shows one entry's full status, error reason and capabilities, redacted.
- New `hactl get repairs [id]`: lists active HA Repairs issues (`--domain`, `--severity`, `--limit`, `--count`) or shows one issue, redacted.
- New `hactl check`: runs HA's configuration check (`POST /api/config/core/check_config`) without reloading or restarting; prints `{ "valid": true }` on success or fails with `ha_error` carrying HA's redacted validation errors.
- New `hactl diagnose [entity-id]`: one-shot read-only troubleshooting bundle (also accepts `--device <id>` or `--integration <domain>`, or no target for instance-wide triage) combining entity/device state, config entry health, matching Repairs issues, related resources and recent integration log lines in one redacted JSON response.
- Root `--help` and `get --help` document the new read-only commands.

## Capabilities

### New Capabilities
- `diagnostics`: integration health (`get integrations`), Repairs issues (`get repairs`), config validation (`check`), and one-shot troubleshooting bundles (`diagnose`).

### Modified Capabilities
- `resources`: add `integrations` and `repairs` to `hactl get` help.
- `queries`: list `check` and `diagnose` among the read-only commands in root `--help`.
- `redaction`: cover `get integrations`, `get repairs`, `check` and `diagnose` outputs under the shared redaction guarantee.

## Impact

- New commands: `src/commands/get/integrations.ts`, `src/commands/get/repairs.ts`, `src/commands/check.ts`, `src/commands/diagnose.ts`, wired in `src/commands/get/index.ts` and `src/app.ts`.
- New HTTP helper `postJson` in `src/ha.ts` for `/api/config/core/check_config`, plus WebSocket calls `config_entries/get`, `repairs/list_issues`, `search/related`, and Core log reader reuse from `src/commands/logs.ts`.
- Root `--help`, `get --help`, and new command `--help` texts; unit tests in `tests/`.
- No new dependencies.
