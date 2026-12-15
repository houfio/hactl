import { type } from 'arktype';
import { HaError, TimeoutError, UsageError } from '../core/errors.ts';
import { withHa, type ConnectionEnv } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';

// Below the reply timeout, so HA gets to report that it gave up.
export const renderSeconds = 5;
export const answerMs = 10_000;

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

export async function renderTemplate(deps: ConnectionEnv, template: string) {
  if (template.trim() === '') {
    throw new UsageError('the template is empty');
  }

  return withHa(deps, async ({ session }) => {
    try {
      return await render(session, template);
    } catch (error) {
      throw explain(error as Error);
    }
  });
}
