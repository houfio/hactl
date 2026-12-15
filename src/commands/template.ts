import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { printJson, type HactlContext } from '../cli/context.ts';
import { HaError, TimeoutError, UsageError } from '../core/errors.ts';
import { withHa } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import { resolveActiveContext } from '../local/active.ts';

// Below the reply timeout, so HA gets to report that it gave up.
const renderSeconds = 5;
const answerMs = 10_000;

const rendered = type({ result: 'unknown' });
const report = type({ error: 'string', level: 'string' });

interface Rendering {
  readonly result: unknown;
  readonly warnings: readonly string[];
}

/** Resolves with HA's first render, or fails with the first error it reports. */
async function render(session: HaSession, template: string): Promise<Rendering> {
  const warnings = new Set<string>();
  const outcome = Promise.withResolvers<Rendering>();
  // Errors can arrive before the command is accepted, which is when this is first awaited.
  outcome.promise.catch(() => undefined);
  await session.stream(
    'render_template',
    { template, timeout: renderSeconds, report_errors: true },
    (event) => {
      const success = rendered(event);
      if (!(success instanceof type.errors)) {
        outcome.resolve({ result: success.result, warnings: [...warnings] });
        return;
      }
      const problem = report(event);
      if (problem instanceof type.errors) {
        outcome.reject(new HaError('render_template sent an unexpected event'));
      } else if (problem.level === 'WARNING') {
        warnings.add(problem.error);
      } else {
        outcome.reject(new HaError(problem.error));
      }
    }
  );
  return Promise.race([
    outcome.promise,
    session.wait(answerMs).then(() => {
      throw new TimeoutError('render_template sent no result');
    })
  ]);
}

function explain(error: Error): Error {
  if (
    error instanceof HaError &&
    /^(?:render_template failed: )?Exceeded maximum execution time of \d+(?:\.\d+)?s\.?$/.test(
      error.message
    )
  ) {
    return new TimeoutError(`the template did not finish within ${renderSeconds} seconds`);
  }
  return error;
}

export const templateCommand = buildCommand<{}, [string], HactlContext>({
  docs: {
    brief: 'Render a Jinja template on Home Assistant',
    fullDescription: `Render a Jinja template on Home Assistant

Renders <template> on the active context to try it before putting it in the
configuration. - reads the template from standard input to EOF. Empty templates
are rejected. A template cannot call services, so nothing on the instance
changes.

Output: a string is printed as text with a final newline if needed. An empty
string prints nothing. Other results, such as a number, boolean, list or
object, print as JSON.

Warnings, such as an undefined variable, go to standard error as
\`warning: <message>\` without changing the exit code. A template that cannot be
rendered fails ha_error. Variables an automation or script would supply, such
as trigger, are not defined here. Stand in for them with {% set %}.

hactl asks Home Assistant to finish within ${renderSeconds} seconds. A reported
render timeout, no reply within ${answerMs / 1000} seconds, or no result within
${answerMs / 1000} seconds of acknowledgement fails timeout. An expensive
template slows Home Assistant while it runs.

Results print as Home Assistant renders them; a template that reads states can
print their values, credentials included.

  hactl template "{{ states('sensor.outside_temperature') }}"
  hactl template "{{ states.light | selectattr('state', 'eq', 'on') | map(attribute='entity_id') | list }}"
  hactl template - < sensor.jinja
  hactl template "{% set trigger = {'to_state': {'state': 'on'}} %}{{ trigger.to_state.state }}"`
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        { brief: 'Jinja template, or - for standard input', placeholder: 'template', parse: String }
      ]
    }
  },
  async func(_flags, argument) {
    const template = argument === '-' ? await this.readStdin() : argument;
    if (template.trim() === '') {
      throw new UsageError('the template is empty');
    }
    const active = await resolveActiveContext(this);
    await withHa(
      this,
      async ({ session }) => {
        try {
          const { result, warnings } = await render(session, template);
          for (const warning of warnings) {
            this.process.stderr.write(`warning: ${warning}\n`);
          }
          if (typeof result !== 'string') {
            printJson(this, result);
          } else if (result !== '') {
            this.process.stdout.write(result.endsWith('\n') ? result : `${result}\n`);
          }
        } catch (error) {
          throw explain(error as Error);
        }
      },
      active
    );
  }
});
