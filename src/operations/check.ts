import { type } from 'arktype';
import { liveReferences } from '../apply/refs.ts';
import type { ResourceEnv } from '../apply/types.ts';
import { ConfigInvalidError, HaError } from '../core/errors.ts';
import { getConfig, getJson, withHa } from '../ha/http.ts';
import { resolveActiveContext } from '../local/active.ts';
import { documentReferences } from './documents.ts';

const checkTimeoutMs = 60_000;

/** HA's `check_config` answer; errors and warnings are each one text, one message per line. */
const checkResult = type({
  result: "'valid' | 'invalid'",
  'errors?': 'string | null',
  'warnings?': 'string | null'
});

export async function checkConfig(deps: ResourceEnv, strict = false, references = false) {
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
  const yaml = {
    valid: true,
    ...(result.warnings ? { warnings: result.warnings } : {})
  };
  if (!references) return yaml;
  return withHa(
    deps,
    async (ha) => {
      const rows = await documentReferences({ ...ha, context: deps });
      const live = await liveReferences(ha.session, ha.read);
      const issues = rows.filter(({ target }) => !live[target.kind]?.has(target.id));
      if (strict && issues.length) {
        throw new ConfigInvalidError(
          issues
            .map(
              ({ kind, id, path, target }) =>
                `${kind} "${id}" at ${path}: missing ${target.kind} "${target.id}"`
            )
            .join('; ')
        );
      }
      return { ...yaml, issues };
    },
    active
  );
}
