import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { optionsDomain, parseRef } from '../../src/ha/flow.ts';
import { resolveActiveContext } from '../../src/local/active.ts';
import { checkFields, formFields } from '../../src/operations/flow-fields.ts';
import { abortFlow, availableFlows, resumeFlow, startFlow } from '../../src/operations/flow.ts';
import { jsonResponse } from './fake-ha.ts';
import { setup } from './helpers.ts';

async function fixture() {
  const env = await setup();
  const { home, keychain, ha, fetch } = env;
  const deps = {
    cwd: home,
    homedir: home,
    env: {},
    keychain,
    connect: ha.connect,
    fetch: fetch.fetch,
    scrubToken: () => {}
  };
  ha.results['config_entries/get'] = [
    { entry_id: 'entry1', domain: 'custom', supports_options: true },
    { entry_id: 'entry2', domain: 'custom', supports_options: false, supports_reconfigure: true }
  ];
  return { ...env, deps };
}

test('discovery preserves unfamiliar and overridden handlers without probing flows or manifests', async () => {
  const { deps, fetch, ha } = await fixture();
  fetch.respond = ({ url }) =>
    jsonResponse(
      url.endsWith('=helper')
        ? ['override']
        : url.endsWith('=integration')
          ? ['custom']
          : ['unknown', 'override', 'custom', 'custom']
    );
  assert.deepEqual(await availableFlows(deps), [
    { domain: 'custom', type: 'integration' },
    { domain: 'override', type: 'helper' },
    { domain: 'unknown', type: undefined }
  ]);
  assert.ok(
    fetch.requests.every((r) => r.init?.method === 'GET' && r.url.includes('/flow_handlers'))
  );
  assert.deepEqual(ha.urls, []);
});

test('options eligibility belongs to one entry, independent of creation or reconfiguration', async () => {
  const { deps, fetch } = await fixture();
  const active = await resolveActiveContext(deps, 'read');
  assert.equal(await optionsDomain(deps, active, 'entry1'), 'custom');
  await assert.rejects(optionsDomain(deps, active, 'entry2'), { code: 'conflict' });
  await assert.rejects(optionsDomain(deps, active, 'absent'), { code: 'not_found' });
  assert.deepEqual(fetch.requests, []);
});

test('abort directly addresses one namespace, with no GET or retry', async () => {
  const { deps, fetch } = await fixture();
  fetch.respond = () => jsonResponse({ message: 'Flow aborted' });
  assert.deepEqual(await abortFlow(deps, 'options:abc'), { type: 'aborted', id: 'options:abc' });
  assert.deepEqual(
    fetch.requests.map((r) => [r.init?.method, r.url]),
    [['DELETE', 'https://ha.example/api/config/config_entries/options/flow/abc']]
  );
  fetch.respond = () => jsonResponse({}, 404);
  await assert.rejects(resumeFlow(deps, parseRef('config:abc')), { code: 'not_found' });
  assert.throws(() => parseRef('config:../entry'), { code: 'usage_error' });
});

test('inspection can finish options but cannot substitute a domain for an entry ID', async () => {
  const { deps, fetch } = await fixture();
  const ref = parseRef('options:abc');
  const terminal = { type: 'create_entry', flow_id: 'abc', handler: 'entry1' };
  fetch.respond = () => jsonResponse(terminal);
  assert.deepEqual(await resumeFlow(deps, ref, { queued: true }), {
    type: 'updated',
    domain: 'custom',
    configEntry: 'entry1'
  });
  fetch.respond = () => jsonResponse({ ...terminal, handler: 'custom' });
  await assert.rejects(resumeFlow(deps, ref), { code: 'ha_error' });
  assert.ok(fetch.requests.every((r) => r.init?.method === 'GET'));
});

const ref = parseRef('config:abc');
const form = {
  flow_id: 'abc',
  handler: 'custom',
  step_id: 'brand_new',
  type: 'form',
  data_schema: [
    {
      name: 'limit',
      selector: { number: { min: 0, max: 10 } },
      required: true,
      default: 0,
      description: { suggested_value: 2 }
    },
    {
      name: 'name',
      selector: { text: {} },
      default: 'private',
      description: { suggested_value: 'private' }
    },
    { name: 'locked', selector: { text: { read_only: true } } },
    {
      name: 'more',
      type: 'expandable',
      visible: { field: 'limit', operator: 'in', value: [1, 2] },
      schema: [{ name: 'flag', type: 'boolean' }]
    }
  ]
};

test('nested forms preserve constraints and separate safe suggestions from defaults', () => {
  const fields = formFields(form.data_schema, ref);
  assert.doesNotMatch(JSON.stringify(fields), /private/);
  assert.deepEqual(fields[0], {
    name: 'limit',
    type: 'value',
    required: true,
    readOnly: false,
    visible: undefined,
    selector: { number: { min: 0, max: 10 } },
    default: 0,
    suggested: 2
  });
  checkFields(fields, { limit: 1, more: { flag: false } }, ref);
  for (const input of [
    { locked: true },
    { other: 1 },
    { more: {} },
    { limit: 1, more: { extra: 1 } }
  ]) {
    assert.throws(() => checkFields(fields, input, ref), { code: 'usage_error' });
  }
});

test('visibility follows chained defaults regardless of field order and never submits them', () => {
  const fields = formFields(
    [
      { name: 'detail', type: 'string', visible: { field: 'enabled', operator: 'exists' } },
      {
        name: 'enabled',
        type: 'boolean',
        default: true,
        visible: { field: 'mode', operator: 'not_in', value: [0, 2] }
      },
      { name: 'mode', type: 'integer', default: 0 }
    ],
    ref
  );
  assert.throws(() => checkFields(fields, { detail: 'hidden' }, ref), { code: 'usage_error' });
  const input = { mode: 1, detail: 'visible' };
  checkFields(fields, input, ref);
  assert.deepEqual(input, { mode: 1, detail: 'visible' });
});

test('sensitive or unknown fields block the entire form before submission', async () => {
  await Promise.all(
    [
      { type: 'string', secret: true },
      { selector: { text: { type: 'password' } } },
      { selector: { unfamiliar: {} } },
      { selector: { number: {}, text: {} } },
      { selector: { entity: { filter: [{ secret: true }] } } },
      { type: 'boolean', visible: { operator: 'unsupported' } }
    ].map(async (field) => {
      const { deps, fetch } = await fixture();
      const child = { name: 'value', default: 'private', ...field };
      fetch.respond = ({ url }) =>
        jsonResponse(
          url.endsWith('handlers')
            ? ['custom']
            : { ...form, data_schema: [{ name: 'more', type: 'expandable', schema: [child] }] }
        );
      await assert.rejects(resumeFlow(deps, ref, {}), {
        code: 'ha_error',
        message: /^Unsupported or sensitive configuration step$/
      });
      assert.ok(fetch.requests.every((r) => r.init?.method === 'GET'));
    })
  );
});

test('an unknown menu branch is allowed by HA, not a local list; stop on unsupported transitions', async () => {
  const menu = { ...form, type: 'menu', menu_options: ['novel'] };
  await Promise.all(
    ['form', 'progress', 'external', 'other'].map(async (type) => {
      const { deps, fetch } = await fixture();
      fetch.respond = ({ url, init }) =>
        jsonResponse(
          url.endsWith('handlers')
            ? ['custom']
            : init?.method === 'GET'
              ? menu
              : { ...form, type, url: 'private' }
        );
      await assert.rejects(resumeFlow(deps, ref, { next_step_id: 'missing' }), {
        code: 'usage_error'
      });
      const next = resumeFlow(deps, ref, { next_step_id: 'novel' });
      if (type === 'form') assert.equal((await next).type, 'form');
      else await assert.rejects(next, { code: 'ha_error', hint: /flow abort config:abc/ });
      assert.equal(fetch.requests.filter((r) => r.init?.method === 'POST').length, 1);
    })
  );
});

test('only supplied editable values reach HA, not defaults or suggestions', async () => {
  const { deps, fetch } = await fixture();
  fetch.respond = ({ url, init }) =>
    jsonResponse(
      url.endsWith('handlers')
        ? ['custom']
        : init?.method === 'GET'
          ? form
          : { ...form, type: 'create_entry', result: { domain: 'custom', entry_id: 'new' } }
    );
  assert.equal((await resumeFlow(deps, ref, { limit: 2 })).type, 'created');
  assert.equal(fetch.requests.at(-1)?.init?.body, '{"limit":2}');
});

test('unknown outcome after a single start is never retried', async () => {
  const { deps, fetch } = await fixture();
  fetch.respond = ({ init }) => {
    if (init?.method === 'GET') return jsonResponse(['custom']);
    throw new Error('lost reply');
  };
  await assert.rejects(startFlow(deps, 'config', 'custom'), /uncertain/);
  assert.equal(fetch.requests.length, 2);
});

test('steps get time for approval on a device, and a timeout says so', async (t) => {
  const { deps, fetch } = await fixture();
  const limits = new Map<AbortSignal, number>();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    const signal = timeout(ms);
    limits.set(signal, ms);
    return signal;
  });
  fetch.respond = ({ url, init }) => {
    if (url.endsWith('handlers')) return jsonResponse(['custom']);
    if (init?.method === 'GET') return jsonResponse(form);
    if (init?.method === 'DELETE') return jsonResponse({ message: 'Flow aborted' });
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  await assert.rejects(resumeFlow(deps, ref, { limit: 2 }), {
    code: 'ha_error',
    message: /uncertain/,
    hint: /approval on the device/
  });
  await abortFlow(deps, 'config:abc');
  assert.deepEqual(
    fetch.requests.map((r) => [r.init?.method, limits.get(r.init!.signal!)]),
    [
      ['GET', 120_000],
      ['GET', 10_000],
      ['POST', 120_000],
      ['DELETE', 10_000]
    ]
  );
});

test('an unreadable success reply is uncertain, not a refusal or a retry', async () => {
  const { run, fetch } = await fixture();
  fetch.respond = ({ init }) =>
    init?.method === 'GET' ? jsonResponse(['custom']) : new Response('{"private":');
  const result = await run(['flow', 'start', 'custom']);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^ha_error: Flow outcome uncertain/);
  assert.doesNotMatch(result.stderr, /private/);
  assert.equal(fetch.requests.length, 2);
});

test('flow usage failures are offline and do not echo malformed input', async () => {
  const { run, fetch, ha } = await fixture();
  await Promise.all(
    [
      ['submit', 'config:abc', '--file', '-'],
      ['show', 'abc'],
      ['abort', 'options:../..'],
      ['submit', 'config:abc', '--dry-run', '--file', '-'],
      ['start', 'x', '--dry-run']
    ].map(async (args) => {
      const r = await run(['flow', ...args], '[private]');
      assert.equal(r.exitCode, 252, r.stderr);
      assert.doesNotMatch(r.stderr, /private/);
    })
  );
  assert.deepEqual(fetch.requests, []);
  assert.deepEqual(ha.urls, []);
});

test('CLI discovers, starts and handles immediate completion or dependency refusal', async () => {
  const { run, fetch } = await fixture();
  fetch.respond = ({ init }) =>
    jsonResponse(
      init?.method === 'GET'
        ? ['custom']
        : {
            ...form,
            type: 'create_entry',
            result: { domain: 'custom', entry_id: 'new', title: 'private' }
          }
    );
  assert.equal((await run(['flow', 'available'])).exitCode, 0);
  assert.deepEqual((await run(['flow', 'start', 'custom'])).json(), {
    type: 'created',
    domain: 'custom',
    configEntry: 'new'
  });
  assert.match((await run(['flow', 'start', 'absent'])).stderr, /^not_found/);
  fetch.respond = ({ init }) =>
    init?.method === 'GET' ? jsonResponse(['custom']) : new Response('private', { status: 400 });
  const failed = await run(['flow', 'start', 'custom']);
  assert.match(failed.stderr, /^ha_error/);
  assert.doesNotMatch(failed.stderr, /private|config:/);
});

test('HA aborts do not suggest resume, explicit cancellation succeeds', async () => {
  const { run, fetch } = await fixture();
  fetch.respond = ({ url, init }) =>
    jsonResponse(
      url.endsWith('handlers')
        ? ['custom']
        : init?.method === 'DELETE'
          ? { message: 'Flow aborted' }
          : { ...form, type: 'abort', reason: 'already_configured' }
    );
  const result = await run(['flow', 'start', 'custom']);
  assert.match(result.stderr, /^ha_error: .*already_configured/);
  assert.doesNotMatch(result.stderr, /flow submit/);
  assert.deepEqual((await run(['flow', 'abort', 'config:abc'])).json(), {
    id: 'config:abc',
    type: 'aborted'
  });
});

test('options use the original entry across commands and omit withheld text', async () => {
  const { run, fetch } = await fixture();
  fetch.respond = ({ init, url }) =>
    jsonResponse({
      ...form,
      handler: 'entry1',
      type: init?.method === 'POST' && url.endsWith('/abc') ? 'create_entry' : 'form'
    });
  assert.match((await run(['flow', 'options', 'entry2'])).stderr, /^conflict/);
  assert.equal(fetch.requests.length, 0);
  const opened = await run(['flow', 'options', 'entry1']);
  assert.match(opened.stdout, /options:abc/);
  assert.doesNotMatch(opened.stdout, /private/);
  assert.equal((await run(['flow', 'show', 'options:abc'])).stdout, opened.stdout);
  const result = await run(['flow', 'submit', 'options:abc', '--file', '-'], 'limit: 4');
  assert.deepEqual(result.json(), { type: 'updated', domain: 'custom', configEntry: 'entry1' });
});

for (const status of [200, 400])
  test(`HTTP ${status} corrections are resumable without raw diagnostics`, async () => {
    const { home, run, fetch } = await fixture();
    const path = join(home, 'form.yaml');
    await writeFile(path, 'name: private');
    fetch.respond = ({ url, init }) =>
      url.endsWith('handlers')
        ? jsonResponse(['custom'])
        : init?.method === 'GET'
          ? jsonResponse(form)
          : jsonResponse(
              {
                ...form,
                errors: {
                  name: 'private',
                  limit: ['required field missing'],
                  base: 'need_lower_upper'
                },
                message: 'private'
              },
              status
            );
    const result = await run(['flow', 'submit', 'config:abc', '--file', path]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^config_invalid: .*need_lower_upper/);
    assert.match(result.stderr, /limit: invalid/);
    assert.match(result.stderr, /config:abc/);
    assert.doesNotMatch(result.stderr, /private/);
  });
