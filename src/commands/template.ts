import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import { HaError, TimeoutError, UsageError } from '../errors.ts';
import { collectSecrets, hideSecrets, redactData, redactText } from '../redact.ts';
import { states as stateList } from '../resources.ts';
import type { Secret } from '../secret.ts';
import { openHa, type HaSession } from '../ws.ts';
import { parseResult } from './get/read.ts';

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

Renders <template> on the active context, to try it before putting it in the configuration.
With - the template is read from standard input to EOF. Empty templates are rejected.
A template cannot call services, so nothing on the instance changes, and no admin
token is needed.

Output: a string is printed as text with a final newline if needed; an empty string prints
nothing. Other results, such as a number, boolean, list or object, are printed as JSON.

Warnings, such as an undefined variable, go to standard error as \`warning: <message>\` and do
not change the exit code. A template that cannot be rendered fails with ha_error. Variables
that an automation or script would supply, such as trigger, are not defined here: stand in
for them with {% set %}.

hactl asks Home Assistant to finish rendering within ${renderSeconds} seconds. A reported render
timeout, no reply to the render request within ${answerMs / 1000} seconds, or no result within
${answerMs / 1000} seconds of acknowledgement fails with timeout.
An expensive template slows Home Assistant down while it runs.

Values that hactl hides elsewhere, such as password states and camera tokens, are printed as
REDACTED when their full value appears, even inside other words. This guards against
accidents, not intent: a template that cuts up or encodes a secret can get past it.
A secret without a recognizable name or shape cannot be caught.

Replace the example entity ID with your own; for the input example, use a file you created.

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
    const { token } = active;
    const session = await openHa(this.connect, active);
    let secrets: ReadonlySet<string> = new Set();
    try {
      // Rendered text no longer says where a value came from, so the secrets are looked up first.
      secrets = collectSecrets(
        parseResult(stateList, await session.send('get_states'), 'get_states', token)
      );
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
    } finally {
      session.close();
    }
  }
});
