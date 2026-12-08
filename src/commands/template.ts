import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import { HaError, TimeoutError, UsageError } from '../errors.ts';
import { withHa } from '../ha.ts';
import { collectSecrets, hideSecrets, redactData, redactText } from '../redact.ts';
import type { Secret } from '../secret.ts';
import type { HaSession } from '../ws.ts';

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

/** HA's messages can quote values from the instance. */
function explain(error: Error, secrets: ReadonlySet<string>, token: Secret): Error {
  const clean = (message: string) =>
    redactText(String(hideSecrets(message, secrets, token)), token);
  if (
    error instanceof HaError &&
    /^(?:render_template failed: )?Exceeded maximum execution time of \d+(?:\.\d+)?s\.?$/.test(
      error.message
    )
  ) {
    return new TimeoutError(`the template did not finish within ${renderSeconds} seconds`);
  }
  return error instanceof HaError
    ? new HaError(clean(error.message), error.hint === undefined ? undefined : clean(error.hint))
    : error;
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

Values hactl hides elsewhere, such as password states and camera tokens, print
as REDACTED when their full value appears, even inside other words. This guards
against accidents, not intent: a template that cuts up or encodes a secret can
get past it. Other secrets may not be caught.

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
    let secrets: ReadonlySet<string> = new Set();
    await withHa(
      this,
      async ({ session, token, read }) => {
        try {
          // Rendered text no longer says where a value came from, so the secrets are looked up first.
          secrets = collectSecrets(await read('states'));
          const { result, warnings } = await render(session, template);
          for (const warning of warnings) {
            const text = redactText(String(hideSecrets(warning, secrets, token)), token);
            this.process.stderr.write(`warning: ${text}\n`);
          }
          const safe = hideSecrets(result, secrets, token);
          if (typeof safe !== 'string') {
            printJson(this, redactData(safe, token));
          } else if (safe !== '') {
            const text = redactText(safe, token);
            this.process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
          }
        } catch (error) {
          throw explain(error as Error, secrets, token);
        }
      },
      active
    );
  }
});
