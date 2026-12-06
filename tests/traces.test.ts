import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, haFixtures, hactl, tempDir } from './helpers.ts';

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

/** A home whose active context `home` has a token the fake HA accepts, with the standard registries. */
async function setup() {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'contexts.json'),
    JSON.stringify({
      contexts: [{ name: 'home', url: 'https://ha.example', install: { type: 'haos' } }]
    })
  );
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: 'home' }));
  const keychain = new FakeKeychain();
  const ha = new FakeHa();
  keychain.tokens.set('home', ha.token);
  ha.results = { ...fixtures, 'trace/list': [], 'trace/contexts': {} };
  const traces = (...args: string[]) => hactl(['traces', ...args], { home, keychain, ha });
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

test('no stored runs prints an empty array', async () => {
  const { traces } = await setup();
  const result = await traces('script.notify_all');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.json(), []);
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
            service_data: { code: 'REDACTED', message: 'light on' }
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

test('last resolves the newest stored run', async () => {
  const { traces, ha } = await setup();
  const older = { ...hallTrace, run_id: 'run-old' };
  const newer = {
    ...hallTrace,
    run_id: 'run-new',
    timestamp: { start: '2026-01-02T08:00:00+00:00', finish: null },
    context: { id: '01CTXNEW', parent_id: null, user_id: null }
  };
  ha.results['trace/list'] = [newer, older];
  ha.results['trace/get'] = newer;
  const result = (await traces('automation.hall_light', 'last')).json() as {
    run: string;
    context: string;
  };
  assert.equal(result.run, 'run-new');
  assert.equal(result.context, '01CTXNEW');
});

test('--summary keeps the errored and final steps without variables', async () => {
  const { traces, ha } = await setup();
  const failed = {
    ...hallTrace,
    error: 'Error rendering template: boom password=hunter2',
    trace: {
      trigger: hallTrace.trace['trigger'],
      'action/0': [
        {
          path: 'action/0',
          timestamp: '2026-01-01T08:00:01.000000+00:00',
          error: 'boom password=hunter2',
          template_errors: ['bad api_key=xyz789'],
          changed_variables: { secret: 'x' }
        }
      ]
    }
  };
  ha.results['trace/list'] = [failed];
  ha.results['trace/get'] = failed;
  const result = await traces('automation.hall_light', 'run-1', '--summary');
  assert.deepEqual(result.json(), {
    run: 'run-1',
    start: '2026-01-01T08:00:00.000000+00:00',
    state: 'stopped',
    finish: '2026-01-01T08:00:02.000000+00:00',
    execution: 'finished',
    trigger: 'state of binary_sensor.hall_motion',
    lastStep: 'action/1',
    error: 'Error rendering template: boom password=REDACTED',
    context: '01CTXHALL',
    steps: [
      {
        path: 'action/0',
        time: '2026-01-01T08:00:01.000000+00:00',
        error: 'boom password=REDACTED',
        templateErrors: ['bad api_key=REDACTED']
      }
    ]
  });
});

test('--context resolves a context id back to its run', async () => {
  const { traces, ha } = await setup();
  ha.results['trace/contexts'] = {
    '01CTXHALL': { domain: 'automation', item_id: 'auto-hall-light', run_id: 'run-1' }
  };
  ha.results['trace/list'] = [hallTrace];
  ha.results['trace/get'] = hallTrace;
  const result = (await traces('--context', '01CTXHALL')).json() as {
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
  const context = await traces('--context', '01NOPE');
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

test('a non-automation id or bad shape is a usage_error without connecting', async () => {
  const { traces, ha } = await setup();
  await Promise.all(
    [
      ['light.kitchen'],
      ['not-an-id'],
      ['automation.hall_light', 'run-1', '--context', '01X'],
      ['--context', '01X', 'automation.hall_light'],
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

test('an unknown entity is not_found; one without an id says why', async () => {
  const { traces } = await setup();
  const missing = await traces('automation.nope');
  assert.equal(missing.stdout, '');
  assert.equal(missing.stderr, 'not_found: entity "automation.nope" does not exist\n');
  const legacy = await traces('automation.legacy');
  assert.equal(legacy.stdout, '');
  assert.equal(
    legacy.stderr,
    'not_found: Home Assistant keeps no traces for "automation.legacy"\nhint: Give the automation an `id` in its configuration.\n'
  );
});

test('a token refused for traces fails with ha_error asking for an admin token', async () => {
  const { traces, ha } = await setup();
  ha.failures['trace/list'] = { code: 'unauthorized', message: 'Unauthorized' };
  const result = await traces('automation.hall_light');
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'ha_error: Home Assistant refused access to traces: they need an admin token\n'
  );
});

test('secrets, states and codes are redacted; a states read failure aborts', async () => {
  const { traces, ha } = await setup();
  ha.results['get_states'] = [
    {
      entity_id: 'input_text.alarm',
      state: 'hunter2',
      attributes: { mode: 'password' },
      last_changed: '2026'
    }
  ];
  const leaky = {
    ...hallTrace,
    context: { id: '01CTXLEAK', parent_id: null, user_id: null },
    trace: {
      trigger: [
        {
          path: 'trigger',
          timestamp: '2026-01-01T08:00:00.500000+00:00',
          changed_variables: {
            code_value: 'hunter2',
            helper: {
              entity_id: 'input_text.alarm',
              state: 'hunter2',
              attributes: { mode: 'password' }
            }
          }
        }
      ]
    }
  };
  ha.results['trace/list'] = [leaky];
  ha.results['trace/get'] = leaky;
  const result = await traces('automation.hall_light', 'last');
  assert.equal(result.stdout.includes('hunter2'), false);
  assert.equal(result.stdout.includes('code_value'), true);

  ha.failures['get_states'] = 'broken';
  ha.sent.length = 0;
  const aborted = await traces('automation.hall_light');
  assert.equal(aborted.stdout, '');
  assert.match(aborted.stderr, /^ha_error: get_states failed/);
  assert.equal(
    ha.sent.some((message) => message['type'] === 'trace/list'),
    false
  );
});

test('a step child without a registry entry falls back to domain.item_id', async () => {
  const { traces, ha } = await setup();
  const orphan = {
    ...hallTrace,
    trace: {
      'action/0': [
        {
          path: 'action/0',
          timestamp: '2026-01-01T08:00:01.000000+00:00',
          child_id: { domain: 'script', item_id: 'gone-script', run_id: 'run-x' }
        }
      ]
    }
  };
  ha.results['trace/list'] = [orphan];
  ha.results['trace/get'] = orphan;
  const result = (await traces('automation.hall_light', 'run-1')).json() as {
    steps: { child: { id: string; run: string } }[];
  };
  assert.deepEqual(result.steps[0]?.child, { id: 'script.gone-script', run: 'run-x' });
});
