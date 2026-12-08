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
    brief: 'Validate the YAML configuration without applying it',
    fullDescription: `Validate the YAML configuration without applying it

Asks Home Assistant to check the YAML it would load on restart, includes,
packages and \`!secret\` included, not config entries or integration runtime
setup. Use \`hactl diagnose\` for runtime health. Needs the config integration
and an admin token. Nothing is reloaded or restarted. No answer within 60
seconds fails timeout.

On success, prints {"valid": true} as JSON, adding "warnings" as a string if
non-empty. An invalid configuration fails config_invalid with no output, the
error text on standard error. Use && to run a reload only on success.
Reload one integration's YAML with its reload service, such as \`hactl call
automation.reload\`. For changes that require a restart, \`hactl call
homeassistant.restart\` sends one and \`hactl restart\` waits it out.

Secrets in Home Assistant's error and warning text print as REDACTED. Others
may not be caught.

  hactl check
  hactl check && hactl call homeassistant.reload_all --wait 0`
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
        ? new AdminRequiredError(
            'Home Assistant refused the YAML configuration check: it needs an admin token',
            active.source === 'env'
              ? 'Set HACTL_TOKEN to a long-lived access token from a Home Assistant administrator.'
              : `Store an admin token with \`hactl ctx token-set ${active.context.name}\`.`
          )
        : error;
    }
    const result = checkResult(body);
    if (result instanceof type.errors) {
      throw new HaError('/api/config/core/check_config did not answer like Home Assistant');
    }
    if (result.result === 'invalid') {
      throw new ConfigInvalidError(
        result.errors
          ? `the configuration is not valid: ${redactText(result.errors, token)}`
          : 'the configuration is not valid',
        'Fix the YAML configuration and run `hactl check` again.'
      );
    }
    printJson(this, {
      valid: true,
      ...(result.warnings ? { warnings: redactText(result.warnings, token) } : {})
    });
  }
});
