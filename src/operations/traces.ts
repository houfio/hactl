import { type } from 'arktype';
import { HaCommandError, HaError, NotFoundError, UsageError } from '../core/errors.ts';
import { compact, isObject } from '../core/util.ts';
import { parseResult, withHa, type ConnectionEnv } from '../ha/http.ts';
import { type entityRegistry, nullableText, type states as stateList } from '../ha/schemas.ts';
import type { HaSession } from '../ha/websocket.ts';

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
  'config?': 'unknown',
  'trace?': { '[string]': traceStep.array() },
  'context?': { id: 'string', 'parent_id?': nullableText, 'user_id?': nullableText }
});

const traceContexts = type({
  '[string]': { domain: 'string', item_id: 'string', run_id: 'string' }
});

export interface TraceFlags {
  readonly eventContext?: string;
  readonly summary?: boolean;
}

interface Target {
  readonly domain: string;
  readonly itemId: string;
  readonly entityId: string;
}

const tracedEntity = /^(automation|script)\.[a-z0-9_]+$/;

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

/** A trace/* command's not_found is a missing run, not a failure of the command. */
function explainTrace(error: unknown, runId: string | undefined): unknown {
  if (!(error instanceof HaCommandError)) {
    return error;
  }
  if (error.haCode === 'not_found') {
    return new NotFoundError(runId === undefined ? error.message : `run "${runId}" does not exist`);
  }
  return error;
}

function chronological(a: string, b: string) {
  try {
    return Temporal.Instant.compare(a, b);
  } catch {
    throw new HaError('Invalid recorded trace timestamp');
  }
}
const byStart = (a: typeof traceItem.infer, b: typeof traceItem.infer) =>
  chronological(a.timestamp.start, b.timestamp.start);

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
    finish: item.timestamp.finish ?? undefined,
    execution: item.script_execution ?? undefined,
    trigger: item.trigger ?? undefined,
    lastStep: item.last_step ?? undefined,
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
    .sort((a, b) => chronological(a.step.timestamp, b.step.timestamp))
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

const record = (v: unknown) => (isObject(v) ? v : {});
const literal = (v: unknown) =>
  typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && !/\{[{%#]/.test(v))
    ? v
    : undefined;
const identifier = (v: unknown) =>
  typeof v === 'string' && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(v) ? v : undefined;
function clockTime(value: unknown) {
  const time = isObject(value) ? value['isoformat'] : value;
  if (typeof time !== 'string' || !/^\d\d:\d\d/.test(time)) return undefined;
  try {
    return Temporal.PlainTime.from(time).toString();
  } catch {
    return undefined;
  }
}
// HA errors can interpolate arbitrary service data even without template delimiters.
const omittedError = '[error details omitted]';

function recordedConfig(config: unknown, path: string) {
  let value = config;
  for (const key of path.replace(/\/entity_id\/\d+$/, '').split('/')) {
    if (Array.isArray(value)) value = value[Number(key)];
    else if (isObject(value)) value = value[key] ?? value[`${key}s`];
    else return {};
  }
  return record(value);
}

function summarize(steps: readonly Step[], config: unknown) {
  const limitations: { code: string; path?: string }[] = [];
  if (!steps.length) limitations.push({ code: 'steps_unavailable' });
  const projected = steps.map(({ path, time, error, templateErrors, child, variables, result }) => {
    const data = record(result);
    const cfg = recordedConfig(config, path);
    const base = compact({
      path,
      time,
      error: error === undefined ? undefined : omittedError,
      templateErrors: templateErrors?.map(() => omittedError),
      child
    });
    const failed = error !== undefined || !!templateErrors;
    const skipped = data['skipped'] === true;
    const status = failed ? 'error' : skipped ? 'skipped' : undefined;
    if (/^trigger(\/|$)/.test(path)) {
      const trigger = record(variables?.['trigger']);
      const to = record(trigger['to_state']);
      return compact({
        ...base,
        type: 'trigger',
        platform: literal(trigger['platform']),
        entity: identifier(trigger['entity_id'] ?? to['entity_id']),
        from: literal(record(trigger['from_state'])['state']),
        to: literal(to['state']),
        outcome: status
      });
    }
    const choice = data['choice'];
    if (choice !== undefined || cfg['choose'] !== undefined || cfg['if'] !== undefined) {
      const selected =
        (typeof choice === 'number' && Number.isSafeInteger(choice) && choice >= 0) ||
        choice === 'then' ||
        choice === 'else' ||
        choice === 'default'
          ? choice
          : undefined;
      if (selected === undefined && !status) limitations.push({ path, code: 'unknown_result' });
      return compact({
        ...base,
        type: 'branch',
        selected,
        outcome: status ?? (selected === undefined ? 'unknown' : undefined)
      });
    }
    const params = record(data['params']);
    if (
      /(?:^|\/)(?:conditions?|if|while|until)(?:\/\d+)?(?:\/entity_id\/\d+)?$/.test(path) ||
      cfg['condition'] !== undefined ||
      typeof data['result'] === 'boolean'
    ) {
      const test = data['result'];
      const outcome = status ?? (test === true ? 'passed' : test === false ? 'failed' : 'unknown');
      if (outcome === 'unknown') limitations.push({ path, code: 'unknown_result' });
      const target = cfg['entity_id'];
      const index = path.match(/\/entity_id\/(\d+)$/)?.[1];
      const entity = identifier(
        data['entity_id'] ??
          (Array.isArray(target)
            ? index !== undefined || target.length === 1
              ? target[Number(index ?? 0)]
              : undefined
            : target)
      );
      const actual = literal(data['state']) ?? clockTime(data['now_time']);
      const above = literal(data['wanted_state_above'] ?? cfg['above']);
      const below = literal(data['wanted_state_below'] ?? cfg['below']);
      const equal = literal(data['wanted_state'] ?? cfg['state']);
      const bounds = compact({
        above,
        below,
        after: clockTime(data['after']),
        before: clockTime(data['before'])
      });
      const range =
        Object.keys(bounds).length > 1 || bounds.after !== undefined || bounds.before !== undefined;
      const expected = range ? bounds : (above ?? below ?? equal);
      const operator = range
        ? 'range'
        : above !== undefined
          ? 'above'
          : below !== undefined
            ? 'below'
            : equal !== undefined
              ? 'equals'
              : undefined;
      return compact({ ...base, type: 'condition', entity, actual, expected, operator, outcome });
    }
    const recordedService =
      typeof params['domain'] === 'string' && typeof params['service'] === 'string'
        ? identifier(`${params['domain']}.${params['service']}`)
        : undefined;
    const service = recordedService ?? identifier(cfg['action'] ?? cfg['service']);
    return compact({ ...base, type: 'action', service, outcome: status });
  });
  return { steps: projected, limitations };
}

function fullRun(
  trace: typeof storedTrace.infer,
  entityOf: (domain: string, itemId: string) => string,
  summary: boolean
): Record<string, unknown> {
  const steps = stepsOf(trace, entityOf);
  const run = { ...runOf(trace) };
  if (summary && run.error !== undefined) run.error = omittedError;
  if (summary && run.trigger && literal(run.trigger) === undefined)
    run.trigger = '[template omitted]';
  return {
    ...run,
    ...(trace.context === undefined ? {} : { context: trace.context.id }),
    ...(summary ? summarize(steps, trace.config) : { steps })
  };
}

async function showRun(
  session: HaSession,
  target: Target,
  runId: string,
  flags: TraceFlags,
  entityOf: (domain: string, itemId: string) => string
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
  const trace = parseResult(storedTrace, result, 'trace/get');
  return fullRun(trace, entityOf, flags.summary === true);
}

export async function readTraces(
  context: ConnectionEnv,
  flags: TraceFlags,
  id?: string,
  run?: string
) {
  if (flags.eventContext !== undefined && (id !== undefined || run !== undefined)) {
    throw new UsageError('--event-context cannot be combined with <id> or <run>');
  }
  if (id === undefined && flags.eventContext === undefined) {
    throw new UsageError('pass an automation or script entity ID, or --event-context <id>');
  }
  if (flags.summary === true && run === undefined && flags.eventContext === undefined) {
    throw new UsageError('--summary applies to a single run, not to the list');
  }
  if (id !== undefined && !tracedEntity.test(id)) {
    throw new UsageError(
      `"${id}" is not an automation or script entity ID such as automation.evening_lights`
    );
  }
  return withHa(context, async ({ session, read }) => {
    const registry = await read('entityRegistry');
    const entityOf = entityNames(registry);

    if (flags.eventContext !== undefined) {
      let found: { domain: string; item_id: string; run_id: string } | undefined;
      try {
        const contexts = parseResult(
          traceContexts,
          await session.send('trace/contexts'),
          'trace/contexts'
        );
        found = contexts[flags.eventContext];
      } catch (error) {
        throw explainTrace(error, undefined);
      }
      if (found === undefined) {
        throw new NotFoundError(`no stored run has context "${flags.eventContext}"`);
      }
      const target: Target = {
        domain: found.domain,
        itemId: found.item_id,
        entityId: entityOf(found.domain, found.item_id)
      };
      return await showRun(session, target, found.run_id, flags, entityOf);
    }

    const current = registry.some((entry) => entry.entity_id === id) ? [] : await read('states');
    const target = resolveTarget(id as string, current, registry);
    let items: (typeof traceItem.infer)[];
    try {
      items = parseResult(
        traceList,
        await session.send('trace/list', {
          domain: target.domain,
          item_id: target.itemId
        }),
        'trace/list'
      ).sort(byStart);
    } catch (error) {
      throw explainTrace(error, undefined);
    }

    if (run === undefined) {
      return items.map(runOf);
    }
    const runId = run === 'last' ? items.at(-1)?.run_id : run;
    if (runId === undefined || !items.some((item) => item.run_id === runId)) {
      throw new NotFoundError(
        run === 'last' ? `no stored runs for "${target.entityId}"` : `run "${run}" does not exist`
      );
    }
    return await showRun(session, target, runId, flags, entityOf);
  });
}
