import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import { AdminRequiredError, HaCommandError, NotFoundError, UsageError } from '../errors.ts';
import {
  collectSecrets,
  hideSecrets,
  hideServiceCodes,
  hideStates,
  redactData,
  redactFields
} from '../redact.ts';
import { compact, entityRegistry, states as stateList } from '../resources.ts';
import type { Secret } from '../secret.ts';
import type { HaSession } from '../ws.ts';
import { openHa } from '../ws.ts';
import { parseResult } from './get/read.ts';
import { readOnce } from './service.ts';

const nullableText = 'string | null';

const traceItem = type({
  run_id: 'string',
  state: 'string',
  timestamp: { start: 'string', 'finish?': nullableText },
  'script_execution?': nullableText,
  'last_step?': nullableText,
  'trigger?': nullableText,
  'error?': 'string',
  'not_triggered?': 'boolean',
  'domain?': 'string',
  'item_id?': 'string'
});

const traceList = traceItem.array();

const traceStep = type({
  'path?': 'string',
  timestamp: 'string',
  'result?': 'unknown',
  'error?': 'string',
  'template_errors?': 'string[]',
  'changed_variables?': 'Record<string, unknown>',
  'child_id?': { domain: 'string', item_id: 'string', run_id: 'string' }
});

const storedTrace = traceItem.and({
  'trace?': { '[string]': traceStep.array() },
  'context?': { id: 'string', 'parent_id?': nullableText, 'user_id?': nullableText }
});

const traceContexts = type({
  '[string]': { domain: 'string', item_id: 'string', run_id: 'string' }
});

interface TraceFlags {
  readonly context?: string;
  readonly summary?: boolean;
}

interface Target {
  readonly domain: string;
  readonly itemId: string;
  readonly entityId: string;
}

const tracedEntity = /^(automation|script)\.[a-z0-9_]+$/;

const text = (value: string | null | undefined) => value ?? undefined;

/** Maps `<domain>.<item_id>` back to an entity id, with the raw id as fallback. */
function entityNames(
  registry: typeof entityRegistry.infer
): (domain: string, itemId: string) => string {
  const byItem = new Map<string, string>();
  for (const entry of registry) {
    if (entry.unique_id !== undefined) {
      byItem.set(`${entry.entity_id.split('.')[0]}.${entry.unique_id}`, entry.entity_id);
    }
  }
  return (domain, itemId) => byItem.get(`${domain}.${itemId}`) ?? `${domain}.${itemId}`;
}

/** The `unique_id` HA stores traces under, resolved through the entity registry. */
function resolveTarget(
  id: string,
  current: typeof stateList.infer,
  registry: typeof entityRegistry.infer
): Target {
  const entry = registry.find((item) => item.entity_id === id);
  if (entry?.unique_id !== undefined) {
    return { domain: id.split('.')[0] as string, itemId: entry.unique_id, entityId: id };
  }
  if (entry !== undefined || current.some((state) => state.entity_id === id)) {
    // HA only stores traces for an automation or script configured with an `id`.
    throw new NotFoundError(
      `Home Assistant keeps no traces for "${id}"`,
      `Give the ${id.split('.')[0]} an \`id\` in its configuration.`
    );
  }
  throw new NotFoundError(`entity "${id}" does not exist`);
}

/** A trace/* command HA refused to a valid token means the token is not an admin's. */
function explainTrace(error: unknown, runId: string | undefined): unknown {
  if (!(error instanceof HaCommandError)) {
    return error;
  }
  if (error.haCode === 'unauthorized') {
    return new AdminRequiredError(
      'Home Assistant refused access to traces: they need an admin token'
    );
  }
  if (error.haCode === 'not_found') {
    return new NotFoundError(runId === undefined ? error.message : `run "${runId}" does not exist`);
  }
  return error;
}

const byStart = (a: typeof traceItem.infer, b: typeof traceItem.infer) =>
  a.timestamp.start.localeCompare(b.timestamp.start);

interface Run {
  readonly run: string;
  readonly start: string;
  readonly state: string;
  readonly finish?: string;
  readonly execution?: string;
  readonly trigger?: string;
  readonly lastStep?: string;
  readonly error?: string;
  readonly notTriggered?: boolean;
}

function runOf(item: typeof traceItem.infer): Run {
  return compact({
    run: item.run_id,
    start: item.timestamp.start,
    state: item.state,
    finish: text(item.timestamp.finish),
    execution: text(item.script_execution),
    trigger: text(item.trigger),
    lastStep: text(item.last_step),
    error: item.error,
    notTriggered: item.not_triggered === true ? true : undefined
  });
}

interface Step {
  readonly path: string;
  readonly time: string;
  readonly result?: unknown;
  readonly error?: string;
  readonly templateErrors?: readonly string[];
  readonly variables?: Readonly<Record<string, unknown>>;
  readonly child?: { readonly id: string; readonly run: string };
}

function stepsOf(
  trace: typeof storedTrace.infer,
  entityOf: (domain: string, itemId: string) => string
): Step[] {
  return Object.entries(trace.trace ?? {})
    .flatMap(([path, elements]) => elements.map((step) => ({ step, fallback: path })))
    .sort((a, b) => a.step.timestamp.localeCompare(b.step.timestamp))
    .map(({ step, fallback }): Step => {
      const variables = Object.fromEntries(
        Object.entries(step.changed_variables ?? {}).filter(([key]) => key !== 'this')
      );
      return compact({
        path: step.path ?? fallback,
        time: step.timestamp,
        result: step.result,
        error: step.error,
        templateErrors: step.template_errors?.length ? step.template_errors : undefined,
        variables: Object.keys(variables).length > 0 ? variables : undefined,
        child:
          step.child_id === undefined
            ? undefined
            : {
                id: entityOf(step.child_id.domain, step.child_id.item_id),
                run: step.child_id.run_id
              }
      });
    });
}

/** Errored steps and the final one, without the variable dumps. */
function summarize(steps: readonly Step[]): Step[] {
  const last = steps.at(-1);
  return steps
    .filter(
      (step) => step === last || step.error !== undefined || step.templateErrors !== undefined
    )
    .map(({ variables: _variables, ...step }) => step);
}

function fullRun(
  trace: typeof storedTrace.infer,
  entityOf: (domain: string, itemId: string) => string,
  summary: boolean
): Record<string, unknown> {
  const steps = stepsOf(trace, entityOf);
  return {
    ...runOf(trace),
    ...(trace.context === undefined ? {} : { context: trace.context.id }),
    steps: summary ? summarize(steps) : steps
  };
}

/** Ordered redaction for trace output: codes, state objects, known secrets, text fields, then token. */
function redactTrace(output: unknown, secrets: ReadonlySet<string>, token: Secret): unknown {
  return redactData(
    redactFields(
      hideSecrets(hideStates(hideServiceCodes(output)), secrets, token),
      new Set(['error', 'templateErrors']),
      token
    ),
    token
  );
}

async function showRun(
  session: HaSession,
  target: Target,
  runId: string,
  flags: TraceFlags,
  entityOf: (domain: string, itemId: string) => string,
  secrets: ReadonlySet<string>,
  token: Secret
): Promise<unknown> {
  let result: unknown;
  try {
    result = await session.send('trace/get', {
      domain: target.domain,
      item_id: target.itemId,
      run_id: runId
    });
  } catch (error) {
    throw explainTrace(error, runId);
  }
  const trace = parseResult(storedTrace, result, 'trace/get', token);
  return redactTrace(fullRun(trace, entityOf, flags.summary === true), secrets, token);
}

export const tracesCommand = buildCommand<
  TraceFlags,
  [string | undefined, string | undefined],
  HactlContext
>({
  docs: {
    brief: 'Read automation and script runs',
    fullDescription: `Read automation and script runs

With an entity ID, prints the runs Home Assistant stored for that automation or
script as a JSON array, oldest first, or [] if none are stored. Each run has
"run", "start" and "state", plus "finish", "execution", "trigger", "lastStep",
"error" and "notTriggered"
when recorded. With <run> or last (the newest run), prints one run as a JSON
object: those fields, its "context" ID when recorded, and "steps" — every
recorded step in the order it happened. Each step has "path", "time" and, when
present, "result", "error",
"templateErrors", changed "variables" (without "this") and "child". A step's
"child" names a script run it started as {"id", "run"}; read it with
\`hactl traces <id> <run>\`. The run's configuration and blueprint inputs are
left out.

--summary applies only when reading one run. It keeps the run's metadata and
only the final step and steps with errors, omitting "variables".

--context <id> takes a Home Assistant event context ID — printed as "context" by
this command and accepted by \`hactl logbook --context\` — and prints the run
that produced it, if Home Assistant still has a trace for it. It cannot be combined
with <id> or <run>. This is an HA event context, not a hactl connection profile.

Home Assistant keeps a limited number of recent runs (stored_traces, 5 by
default for automations); older runs are gone. An automation or script configured
without an \`id\` has no registry entry and no stored traces, and fails with
not_found — give it an \`id\` to trace future runs. An entity in another domain is
a usage_error; an unknown entity, run or context is not_found.

Traces need an admin token. A valid token denied access to traces fails with
ha_error; a token rejected at sign-in fails with unauthorized. A trace request
that gets no reply within 10 seconds fails with timeout. Only reads: nothing
on the instance changes and SSH is not used.

Credentials are printed as REDACTED, including service-call "code" values and
states of password helpers in recorded variables; a secret without a
recognizable name or shape cannot be caught.

Replace the example IDs with ones from your instance.

  hactl traces automation.evening_lights
  hactl traces automation.evening_lights last
  hactl traces script.notify_all last --summary
  hactl traces --context 01JGFNKZ2GMEHB2BFZ2FAEXAMPLE`
  },
  parameters: {
    flags: {
      summary: {
        kind: 'boolean',
        optional: true,
        brief: 'Keep run metadata and only the final step and steps with errors'
      },
      context: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Print the run for this Home Assistant event context ID',
        placeholder: 'id'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'An automation.* or script.* entity ID',
          placeholder: 'id',
          parse: String,
          optional: true
        },
        {
          brief: 'A run ID from the listing, or last',
          placeholder: 'run',
          parse: String,
          optional: true
        }
      ]
    }
  },
  async func(flags, id, run) {
    if (flags.context !== undefined && (id !== undefined || run !== undefined)) {
      throw new UsageError('--context cannot be combined with <id> or <run>');
    }
    if (id === undefined && flags.context === undefined) {
      throw new UsageError('pass an automation or script entity ID, or --context <id>');
    }
    if (flags.summary === true && run === undefined && flags.context === undefined) {
      throw new UsageError('--summary applies to a single run, not to the list');
    }
    if (id !== undefined && !tracedEntity.test(id)) {
      throw new UsageError(
        `"${id}" is not an automation or script entity ID such as automation.evening_lights`
      );
    }
    const active = await resolveActiveContext(this);
    const { token } = active;
    const session = await openHa(this.connect, active);
    try {
      const read = readOnce(session);
      // Read first so collectSecrets has every current secret before traces are queried.
      const current = parseResult(stateList, await read('get_states'), 'get_states', token);
      const secrets = collectSecrets(current);
      const registry = parseResult(
        entityRegistry,
        await read('config/entity_registry/list'),
        'config/entity_registry/list',
        token
      );
      const entityOf = entityNames(registry);

      if (flags.context !== undefined) {
        let found: { domain: string; item_id: string; run_id: string } | undefined;
        try {
          const contexts = parseResult(
            traceContexts,
            await session.send('trace/contexts'),
            'trace/contexts',
            token
          );
          found = contexts[flags.context];
        } catch (error) {
          throw explainTrace(error, undefined);
        }
        if (found === undefined) {
          throw new NotFoundError(`no stored run has context "${flags.context}"`);
        }
        const target: Target = {
          domain: found.domain,
          itemId: found.item_id,
          entityId: entityOf(found.domain, found.item_id)
        };
        printJson(
          this,
          await showRun(session, target, found.run_id, flags, entityOf, secrets, token)
        );
        return;
      }

      const target = resolveTarget(id as string, current, registry);
      let items: (typeof traceItem.infer)[];
      try {
        items = parseResult(
          traceList,
          await session.send('trace/list', {
            domain: target.domain,
            item_id: target.itemId
          }),
          'trace/list',
          token
        ).sort(byStart);
      } catch (error) {
        throw explainTrace(error, undefined);
      }

      if (run === undefined) {
        printJson(this, redactTrace(items.map(runOf), secrets, token));
        return;
      }
      const runId = run === 'last' ? items.at(-1)?.run_id : run;
      if (runId === undefined || !items.some((item) => item.run_id === runId)) {
        throw new NotFoundError(
          run === 'last' ? `no stored runs for "${target.entityId}"` : `run "${run}" does not exist`
        );
      }
      printJson(this, await showRun(session, target, runId, flags, entityOf, secrets, token));
    } finally {
      session.close();
    }
  }
});
