import { type } from 'arktype';
import { ConfigInvalidError, HaError } from '../core/errors.ts';
import { getConfig, getJson } from '../ha/http.ts';
import { resolveActiveContext, type SelectionEnv } from '../local/active.ts';

const checkTimeoutMs = 60_000;

/** HA's `check_config` answer; errors and warnings are each one text, one message per line. */
const checkResult = type({
  result: "'valid' | 'invalid'",
  'errors?': 'string | null',
  'warnings?': 'string | null'
});

export async function checkConfig(deps: SelectionEnv & { fetch: typeof fetch }, strict = false) {
  const active = await resolveActiveContext(deps);
  const config = await getConfig(deps.fetch, active);
  if (!config.components.includes('config')) {
    throw new HaError('the instance has no `config` integration, so it cannot check its YAML');
  }
  const body = await getJson(deps.fetch, active, '/api/config/core/check_config', {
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
  if (strict && result.warnings)
    throw new ConfigInvalidError(
      `configuration warnings: ${result.warnings}`,
      'Review the warnings and run `hactl check --strict` again before activation.'
    );
  return {
    valid: true,
    ...(result.warnings ? { warnings: result.warnings } : {})
  };
}
