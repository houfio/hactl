import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext } from '../active.ts';
import type { HactlContext } from '../context.ts';
import { printJson } from '../context.ts';
import { AdminRequiredError, ConfigInvalidError, HaError, UnauthorizedError } from '../errors.ts';
import { getConfig, getJson } from '../ha.ts';
import { redactText } from '../redact.ts';

const checkTimeoutMs = 60_000;

/** HA's `check_config` answer; errors and warnings are each one text, one message per line. */
const checkResult = type({
  result: "'valid' | 'invalid'",
  'errors?': 'string | null',
  'warnings?': 'string | null'
});

export const checkCommand = buildCommand<{}, [], HactlContext>({
  docs: {
    brief: 'Have Home Assistant check its YAML configuration as it would load it on restart',
    fullDescription: `Have Home Assistant check its YAML configuration as it would load it on restart

Covers the YAML configuration only (includes, packages, \`!secret\`), not config entries or
integration runtime setup — \`hactl diagnose\` covers runtime health. The token must belong
to an admin user, and the check itself may take up to 60 seconds (\`timeout\` after that).

On success prints {"valid": true}, adding "warnings" when HA reports them.
When the configuration is invalid it fails with config_invalid carrying HA's error text,
prints nothing on standard output, and an \`&&\`-chained apply is skipped:

  hactl check && hactl call homeassistant.reload_all --wait 0

Apply a valid configuration with \`hactl call homeassistant.reload_all --wait 0\`
(all YAML), \`hactl call automation.reload\` (one domain, without this check) or
\`hactl call homeassistant.restart\`. reload_all and restart run this check again first;
an invalid configuration then fails the call with ha_error, so check first.

Credentials in HA's error and warning text are printed as REDACTED; a secret without a
recognizable name or shape cannot be caught.

  hactl check`
  },
  parameters: {},
  async func() {
    const active = await resolveActiveContext(this);
    const { token } = active;
    const config = await getConfig(this.fetch, active);
    if (!config.components.includes('config')) {
      throw new HaError('the instance has no `config` integration, so it cannot check its YAML');
    }
    let body: unknown;
    try {
      body = await getJson(this.fetch, active, '/api/config/core/check_config', {
        method: 'POST',
        timeoutMs: checkTimeoutMs,
        onTimeout: 'timeout'
      });
    } catch (error) {
      // /api/config accepted the token, so a 401 here means a non-admin token.
      throw error instanceof UnauthorizedError
        ? new AdminRequiredError('the configuration check needs the token of an admin user')
        : error;
    }
    const result = checkResult(body);
    if (result instanceof type.errors) {
      throw new HaError('/api/config/core/check_config did not answer like Home Assistant');
    }
    if (result.result === 'invalid') {
      throw new ConfigInvalidError(
        `the configuration is not valid: ${redactText(result.errors ?? '', token)}`,
        'Fix the YAML configuration and run `hactl check` again.'
      );
    }
    printJson(this, {
      valid: true,
      ...(result.warnings ? { warnings: redactText(result.warnings, token) } : {})
    });
  }
});
