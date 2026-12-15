import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import type { HactlContext } from '../cli/context.ts';
import { printJson } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { ConfigInvalidError, HaError } from '../core/errors.ts';
import { getConfig, getJson } from '../ha/http.ts';
import { resolveActiveContext } from '../local/active.ts';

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
    fullDescription: page({
      notice: `Read only. Requires the config integration and an admin token.`,
      examples: [`hactl check`],
      details: `Asks Home Assistant to check the YAML it would load on restart, includes,
packages and \`!secret\` included, not config entries or integration runtime
setup. Use \`hactl overview\` for runtime health. Nothing is reloaded or restarted. No answer within 60
seconds fails timeout.

On success, prints {"valid": true} as JSON, adding "warnings" as a string if
non-empty. An invalid configuration fails config_invalid with no output, the
error text on standard error. Only reload after success: hactl check && hactl call homeassistant.reload_all.
Reload one integration's YAML with its reload service, such as \`hactl call
automation.reload\`. For changes that require a restart, \`hactl call
homeassistant.restart\` sends one and \`hactl restart\` waits it out.`
    })
  },
  parameters: {},
  async func() {
    const active = await resolveActiveContext(this);
    const config = await getConfig(this.fetch, active);
    if (!config.components.includes('config')) {
      throw new HaError('the instance has no `config` integration, so it cannot check its YAML');
    }
    const body = await getJson(this.fetch, active, '/api/config/core/check_config', {
      method: 'POST',
      timeoutMs: checkTimeoutMs,
      onTimeout: 'timeout'
    });
    const result = checkResult(body);
    if (result instanceof type.errors) {
      throw new HaError('/api/config/core/check_config did not answer like Home Assistant');
    }
    if (result.result === 'invalid') {
      throw new ConfigInvalidError(
        result.errors
          ? `the configuration is not valid: ${result.errors}`
          : 'the configuration is not valid',
        'Fix the YAML configuration and run `hactl check` again.'
      );
    }
    printJson(this, {
      valid: true,
      ...(result.warnings ? { warnings: result.warnings } : {})
    });
  }
});
