# Proposal

## Why

After editing Home Assistant's YAML configuration, the safe next step is to check it before reloading or restarting, and `hactl` cannot do that. Applying the change already works through `hactl call`, but nothing tells a person or agent that the configuration is invalid before it is applied, or what is wrong with it.

## What Changes

- New `hactl check`: asks the instance to check its YAML configuration as it would load it, and prints `{ "valid": true }`, with HA's warnings when there are any.
- An invalid configuration fails with the new error code `config_invalid`, carrying HA's errors, so `hactl check && hactl call homeassistant.reload_all` works.
- The check only reads, so it can be allowed without allowing `call`. It is named among the commands that only read.
- `check --help` explains how to apply a valid configuration with `hactl call`: `homeassistant.reload_all`, `<domain>.reload` and `homeassistant.restart`. There is no reload command of its own.
- The check needs an admin token. A token HA accepts but refuses the check to fails with `ha_error` saying so, not `unauthorized`.
- A check that does not finish within 60 seconds fails with `timeout`; the `timeout` meaning widens to cover it.
- HA's errors and warnings are redacted like any other text from the instance.

## Capabilities

### New Capabilities
- `config-checks`: checking an instance's YAML configuration.

### Modified Capabilities
- `queries`: the top-level help names `check` among the commands that only read.
- `redaction`: covers the errors and warnings of a configuration check.
- `connections`: a request refused to a token HA otherwise accepts, as for a configuration check, is not a rejected token.

## Impact

- New `src/commands/check.ts`; `src/app.ts`, `src/ha.ts` (POST and a per-request timeout), `src/errors.ts`, README.
- Home Assistant: `GET /api/config` and `POST /api/config/core/check_config`, which needs an admin and the `config` integration.
- No SSH, no new dependencies.
