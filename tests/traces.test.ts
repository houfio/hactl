import assert from 'node:assert/strict';
import { test } from 'node:test';
import { haFixtures, setup as baseSetup } from './helpers.ts';

const fixtures = await haFixtures();

const hallTrace = {
  run_id: 'run-1',
  state: 'stopped',
  timestamp: {
    start: '2026-01-01T08:00:00.000000+00:00',
    finish: '2026-01-01T08:00:02.000000+00:00'
  },
  domain: 'automation',
  item_id: 'auto-hall-light',
  script_execution: 'finished',
  last_step: 'action/1',
  trigger: 'state of binary_sensor.hall_motion',
  context: { id: '01CTXHALL', parent_id: null, user_id: 'user-anna' },
  trace: {
    'action/0': [
      {
        path: 'action/0',
        timestamp: '2026-01-01T08:00:01.000000+00:00',
        result: { choice: 'then' },
        changed_variables: { this: { entity_id: 'automation.hall_light' }, choice: 'then' }
      }
    ],
    'condition/0': [
      {
        path: 'condition/0',
        timestamp: '2026-01-01T08:00:00.800000+00:00',
        result: { result: true }
      }
    ],
    trigger: [
      {
        path: 'trigger',
        timestamp: '2026-01-01T08:00:00.500000+00:00',
        changed_variables: {
          this: { entity_id: 'automation.hall_light', state: 'on' },
          trigger: {
            platform: 'state',
            to_state: { entity_id: 'binary_sensor.hall_motion', state: 'on', attributes: {} }
          }
        }
      }
    ],
    'action/1': [
      {
        path: 'action/1',
        timestamp: '2026-01-01T08:00:01.500000+00:00',
        child_id: { domain: 'script', item_id: 'scr-notify-all', run_id: 'run-child' },
        result: {
          params: {
            domain: 'script',
            service: 'notify_all',
            service_data: { code: '1234', message: 'light on' }
          }
        }
      }
    ]
  }
};

const decisionTrace = {
  ...hallTrace,
  config: {
    actions: [
      {
        choose: [
          { conditions: [{ condition: 'numeric_state', entity_id: 'sensor.temp', above: 4 }] }
        ]
      }
    ]
  },
  trace: {
    ...hallTrace.trace,
    'action/0': [{ timestamp: '2026-01-01T08:00:01Z', result: { choice: 0 } }],
    'action/0/choose/0/conditions/0/entity_id/0': [
      {
        timestamp: '2026-01-01T08:00:01Z',
        result: { state: 0, result: false, wanted_state_above: 4 }
      }
    ],
    'action/0/choose/1/conditions/0': [{ timestamp: '2026-01-01T08:00:01Z' }],
    'action/0/choose/1/conditions/1': [
      { timestamp: '2026-01-01T08:00:01Z', result: { skipped: true } }
    ],
    'action/0/choose/0/sequence/0': [
      {
        timestamp: '2026-01-01T08:00:01.000001Z',
        result: {
          params: { domain: 'light', service: 'turn_on', service_data: { message: 'private' } }
        }
      },
      { timestamp: '2026-01-01T08:00:01.000002Z', error: 'unavailable' }
    ]
  }
};

async function setup() {
  const { ha, run } = await baseSetup();
  ha.results = { ...fixtures, 'trace/list': [], 'trace/contexts': {} };
  const traces = (...args: string[]) => run(['traces', ...args]);
  return { traces, ha };
}

test('traces <id> lists the stored runs oldest first with camelCase fields', async () => {
  const { traces, ha } = await setup();
  ha.results['trace/list'] = [
    {
      run_id: 'run-2',
      state: 'stopped',
      timestamp: { start: '2026-01-02T08:00:00+00:00', finish: null },
      domain: 'automation',
      item_id: 'auto-hall-light',
      script_execution: null,
      last_step: null,
      trigger: null,
      not_triggered: true
    },
    {
      run_id: 'run-1',
      state: 'stopped',
      timestamp: { start: '2026-01-01T08:00:00+00:00', finish: '2026-01-01T08:00:02+00:00' },
      domain: 'automation',
      item_id: 'auto-hall-light',
      script_execution: 'finished',
      last_step: 'action/1',
      trigger: 'state of binary_sensor.hall_motion'
    }
  ];
  assert.deepEqual((await traces('automation.hall_light')).json(), [
    {
      run: 'run-1',
      start: '2026-01-01T08:00:00+00:00',
      state: 'stopped',
      finish: '2026-01-01T08:00:02+00:00',
      execution: 'finished',
      trigger: 'state of binary_sensor.hall_motion',
      lastStep: 'action/1'
    },
    {
      run: 'run-2',
      start: '2026-01-02T08:00:00+00:00',
      state: 'stopped',
      notTriggered: true
    }
  ]);
  const sent = ha.sent.find((message) => message['type'] === 'trace/list');
  assert.deepEqual(sent, {
    type: 'trace/list',
    domain: 'automation',
    item_id: 'auto-hall-light',
    id: sent?.['id']
  });
});

test('traces <id> <run> prints the steps in time order with mapped fields', async () => {
  const { traces, ha } = await setup();
  ha.results['trace/list'] = [hallTrace];
  ha.results['trace/get'] = hallTrace;
  const result = await traces('automation.hall_light', 'run-1');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), {
    run: 'run-1',
    start: '2026-01-01T08:00:00.000000+00:00',
    state: 'stopped',
    finish: '2026-01-01T08:00:02.000000+00:00',
    execution: 'finished',
    trigger: 'state of binary_sensor.hall_motion',
    lastStep: 'action/1',
    context: '01CTXHALL',
    steps: [
      {
        path: 'trigger',
        time: '2026-01-01T08:00:00.500000+00:00',
        variables: {
          trigger: {
            platform: 'state',
            to_state: {
              entity_id: 'binary_sensor.hall_motion',
              state: 'on',
              attributes: {}
            }
          }
        }
      },
      { path: 'condition/0', time: '2026-01-01T08:00:00.800000+00:00', result: { result: true } },
      {
        path: 'action/0',
        time: '2026-01-01T08:00:01.000000+00:00',
        result: { choice: 'then' },
        variables: { choice: 'then' }
      },
      {
        path: 'action/1',
        time: '2026-01-01T08:00:01.500000+00:00',
        result: {
          params: {
            domain: 'script',
            service: 'notify_all',
            service_data: { code: '1234', message: 'light on' }
          }
        },
        child: { id: 'script.notify_all', run: 'run-child' }
      }
    ]
  });
  const sent = ha.sent.find((message) => message['type'] === 'trace/get');
  assert.deepEqual(sent, {
    type: 'trace/get',
    domain: 'automation',
    item_id: 'auto-hall-light',
    run_id: 'run-1',
    id: sent?.['id']
  });
});

test('single-run summaries preserve recorded decisions without payloads or state reads', async () => {
  const { ha, traces } = await setup();
  ha.results['trace/list'] = [decisionTrace];
  ha.results['trace/get'] = decisionTrace;
  ha.results['trace/contexts'] = {
    ctx: { domain: 'automation', item_id: decisionTrace.item_id, run_id: 'run-1' }
  };
  const latest = await traces('automation.hall_light', 'last', '--summary');
  assert.equal(latest.exitCode, 0, latest.stderr);
  assert.doesNotMatch(latest.stdout, /private|1234|service_data|variables|attributes|params/);
  const summary = latest.json();
  assert.deepEqual((await traces('automation.hall_light', 'run-1', '--summary')).json(), summary);
  assert.deepEqual((await traces('--event-context', 'ctx', '--summary')).json(), summary);
  assert.ok(!ha.sent.some((m) => m['type'] === 'get_states'));
  assert.partialDeepStrictEqual(summary, {
    steps: [
      { type: 'trigger', platform: 'state', entity: 'binary_sensor.hall_motion', to: 'on' },
      { outcome: 'passed' },
      { selected: 0 },
      { entity: 'sensor.temp', outcome: 'failed', actual: 0, expected: 4, operator: 'above' },
      { outcome: 'unknown' },
      { outcome: 'skipped' },
      { service: 'light.turn_on' },
      { outcome: 'error', error: '[error details omitted]' },
      { child: { run: 'run-child' }, service: 'script.notify_all' }
    ],
    limitations: [{ code: 'unknown_result', path: 'action/0/choose/1/conditions/0' }]
  });
  ha.results['trace/get'] = { ...decisionTrace, trace: {} };
  assert.partialDeepStrictEqual((await traces('--event-context', 'ctx', '--summary')).json(), {
    steps: [],
    limitations: [{ code: 'steps_unavailable' }]
  });
});

test('summaries omit echoed private data and do not invent malformed branch choices', async () => {
  const { ha, traces } = await setup();
  ha.results['trace/list'] = [hallTrace];
  ha.results['trace/get'] = {
    ...hallTrace,
    error: 'private payload',
    trigger: '{{ private }}',
    config: { actions: [null] },
    trace: {
      'action/0': [{ timestamp: hallTrace.timestamp.start, result: { choice: -1 } }],
      'action/1': [
        {
          timestamp: hallTrace.timestamp.finish,
          error: 'service rejected private data',
          template_errors: ['private'],
          result: { params: { domain: [], service: {} } }
        }
      ]
    }
  };
  const res = await traces('automation.hall_light', 'last', '--summary');
  assert.doesNotMatch(res.stdout, /private|selected|service/);
  assert.partialDeepStrictEqual(res.json(), {
    steps: [
      { type: 'branch', outcome: 'unknown' },
      { outcome: 'error', templateErrors: ['[error details omitted]'] }
    ],
    limitations: [{ path: 'action/0', code: 'unknown_result' }]
  });
  assert.match(
    (await traces('automation.hall_light', 'last')).stdout,
    /service rejected private data/
  );
});

test('recorded wall times stay local, instants sort across offsets and missing services stay absent', async () => {
  const { ha, traces } = await setup();
  ha.results['trace/list'] = [hallTrace];
  ha.results['trace/get'] = {
    ...hallTrace,
    trace: {
      'action/0': [{ timestamp: '2026-01-01T07:00:00.000002Z', error: 'error {{ private }}' }],
      'condition/0': [
        {
          timestamp: '2026-01-01T08:00:00.000001+01:00',
          result: {
            now_time: { isoformat: '08:00:00' },
            after: { isoformat: '09:00:00' },
            result: false
          }
        }
      ]
    }
  };
  const res = await traces('automation.hall_light', 'last', '--summary');
  assert.doesNotMatch(res.stdout, /private|service/);
  assert.partialDeepStrictEqual(res.json(), {
    steps: [
      { type: 'condition', actual: '08:00:00', expected: { after: '09:00:00' }, outcome: 'failed' },
      { type: 'action', outcome: 'error' }
    ]
  });
});

test('--event-context resolves a context id back to its run', async () => {
  const { traces, ha } = await setup();
  ha.results['trace/contexts'] = {
    '01CTXHALL': { domain: 'automation', item_id: 'auto-hall-light', run_id: 'run-1' }
  };
  ha.results['trace/list'] = [hallTrace];
  ha.results['trace/get'] = hallTrace;
  const result = (await traces('--event-context', '01CTXHALL')).json() as {
    run: string;
    context: string;
    steps: unknown[];
  };
  assert.equal(result.run, 'run-1');
  assert.equal(result.context, '01CTXHALL');
  assert.equal(result.steps.length, 4);
});

test('an unknown context, run or last on an empty list is not_found', async () => {
  const { traces, ha } = await setup();
  ha.results['trace/list'] = [];
  const context = await traces('--event-context', '01NOPE');
  assert.equal(context.stdout, '');
  assert.equal(context.stderr, 'not_found: no stored run has context "01NOPE"\n');
  const last = await traces('script.notify_all', 'last');
  assert.equal(last.stdout, '');
  assert.equal(last.stderr, 'not_found: no stored runs for "script.notify_all"\n');
  ha.results['trace/list'] = [hallTrace];
  const run = await traces('automation.hall_light', '0123abcd');
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, 'not_found: run "0123abcd" does not exist\n');
});

test('a token refused for traces fails with ha_error asking for an admin token', async () => {
  const { traces, ha } = await setup();
  ha.failures['trace/list'] = { code: 'unauthorized', message: 'Unauthorized' };
  const result = await traces('automation.hall_light');
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'ha_error: Home Assistant refused trace/list: it needs an admin token\n' +
      'hint: Store an admin token with `hactl context login home --token`.\n'
  );
});

test('a non-automation id or bad shape is a usage_error without connecting', async () => {
  const { traces, ha } = await setup();
  await Promise.all(
    [
      ['light.kitchen'],
      ['not-an-id'],
      ['automation.hall_light', 'run-1', '--event-context', '01X'],
      ['--event-context', '01X', 'automation.hall_light'],
      [],
      ['--summary']
    ].map(async (args) => {
      const result = await traces(...args);
      assert.equal(result.stdout, '', args.join(' '));
      assert.match(result.stderr, /^usage_error/, args.join(' '));
    })
  );
  assert.deepEqual(ha.urls, []);
});
