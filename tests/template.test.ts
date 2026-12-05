import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, FakeSsh, hactl, tempDir } from './helpers.ts';

const states = [
  { entity_id: 'input_text.alarm', state: 'hunter2', attributes: { mode: 'password' } },
  { entity_id: 'camera.door', state: 'idle', attributes: { access_token: 'abc123' } }
].map((state) => Object.assign(state, { last_changed: '2026-01-01T00:00:00+00:00' }));

const result = (value: unknown) => ({ result: value });
const warning = (error: string) => ({ error, level: 'WARNING' });
const failure = (error: string) => ({ error, level: 'ERROR' });

async function setup(token?: string) {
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
  if (token !== undefined) {
    ha.token = token;
  }
  keychain.tokens.set('home', ha.token);
  ha.results = { get_states: states };
  const ssh = new FakeSsh();
  const run = (args: readonly string[], stdin?: string) =>
    hactl(['template', ...args], {
      home,
      keychain,
      ha,
      ssh,
      ...(stdin === undefined ? {} : { stdin })
    });
  const sent = (type: string) => ha.sent.find((message) => message['type'] === type);
  /** Runs a template that HA answers with `events`. */
  const renders = (...events: unknown[]) => {
    ha.events = events;
    return run(['{{ x }}']);
  };
  return { run, renders, ha, ssh, sent };
}

test('prints a text result as it is, with a time limit and without SSH', async () => {
  const { renders, sent, ssh } = await setup();
  const output = await renders(result('on'));
  assert.equal(output.exitCode, 0, output.stderr);
  assert.equal(output.stdout, 'on\n');
  assert.equal(sent('render_template')?.['template'], '{{ x }}');
  assert.equal(sent('render_template')?.['timeout'], 5);
  assert.equal(sent('render_template')?.['report_errors'], true);
  assert.equal(ssh.calls.length, 0);
});

test('prints nothing for an empty result and JSON for other values', async () => {
  const cases = [
    ['', ''],
    [[1, 2], '[\n  1,\n  2\n]\n'],
    [15.6, '15.6\n'],
    [false, 'false\n'],
    [null, 'null\n']
  ] as const;
  await Promise.all(
    cases.map(async ([value, expected]) => {
      const { renders } = await setup();
      assert.equal((await renders(result(value))).stdout, expected);
    })
  );
});

test('writes each distinct warning once and still succeeds', async () => {
  const { renders } = await setup();
  const undefinedName = warning("'nope' is undefined");
  const output = await renders(undefinedName, undefinedName, result('ab'), undefinedName);
  assert.equal(output.exitCode, 0);
  assert.equal(output.stdout, 'ab\n');
  assert.equal(output.stderr, "warning: 'nope' is undefined\n");
});

test('an error fails with its first message and no output', async () => {
  const { renders } = await setup();
  const output = await renders(
    warning('careful'),
    failure("'trigger' is undefined"),
    failure('UndefinedError: later')
  );
  assert.equal(output.stdout, '');
  assert.equal(output.stderr, "ha_error: 'trigger' is undefined\n");
});

test('a render error redacts the literal active token', async () => {
  const { renders, ha } = await setup();
  const output = await renders(failure(`invalid input '${ha.token}'`));
  assert.equal(output.exitCode, 1);
  assert.equal(output.stdout, '');
  assert.equal(output.stderr, "ha_error: invalid input 'REDACTED'\n");
});

test('a known secret overlapping the active token cannot expose its suffix', async () => {
  const token = 'eyJhbGci.synthetic.signature';
  const { renders, ha } = await setup(token);
  ha.results['get_states'] = [
    {
      entity_id: 'input_text.alarm',
      state: 'prefix-eyJhbGci',
      attributes: { mode: 'password' },
      last_changed: '2026-01-01T00:00:00Z'
    }
  ];
  const message = `prefix-${token}`;
  const error = await renders(failure(message));
  assert.equal(error.stderr, 'ha_error: REDACTED\n');
  const text = await renders(warning(message), result(message));
  assert.equal(text.stderr, 'warning: REDACTED\n');
  assert.equal(text.stdout, 'REDACTED\n');
  const data = await renders(result({ [message]: message }));
  assert.deepEqual(data.json(), { REDACTED: 'REDACTED' });
});

test('known secrets are hidden in text, structures, warnings and errors', async () => {
  const text = await (
    await setup()
  ).renders(warning('got hunter2'), result('code is hunter2, abc123'));
  assert.equal(text.stdout, 'code is REDACTED, REDACTED\n');
  assert.equal(text.stderr, 'warning: got REDACTED\n');
  const data = await (await setup()).renders(result({ password: 'x1', codes: ['hunter2'] }));
  assert.deepEqual(data.json(), { password: 'REDACTED', codes: ['REDACTED'] });
  const error = await (await setup()).renders(failure("int got invalid input 'hunter2'"));
  assert.equal(error.stderr, "ha_error: int got invalid input 'REDACTED'\n");
  const refused = await setup();
  refused.ha.failures['render_template'] = 'bad hunter2';
  assert.equal(
    (await refused.run(['{{ x }}'])).stderr,
    'ha_error: render_template failed: bad REDACTED\n'
  );
});

test('nothing is rendered when the states cannot be read', async () => {
  const { run, ha, sent } = await setup();
  ha.failures['get_states'] = 'boom';
  assert.equal((await run(['{{ x }}'])).stderr, 'ha_error: get_states failed: boom\n');
  assert.equal(sent('render_template'), undefined);
});

test('HA giving up on a slow template is a timeout', async () => {
  const { run, ha } = await setup();
  ha.failures['render_template'] = {
    code: 'template_error',
    message: 'Exceeded maximum execution time of 5.0s'
  };
  const output = await run(['{{ x }}']);
  assert.equal(output.stderr, 'timeout: the template did not finish within 5 seconds\n');
});

test('a slow template reported as a render event is a timeout', async () => {
  const { run, ha } = await setup();
  ha.events = [{ level: 'ERROR', error: 'Exceeded maximum execution time of 5.0s' }];
  const output = await run(['{{ x }}']);
  assert.equal(output.stderr, 'timeout: the template did not finish within 5 seconds\n');
  assert.equal(output.exitCode, 1);
});

test('a render error quoting the timeout message remains ha_error', async () => {
  const message = "int got invalid input 'Exceeded maximum execution time of 5.0s'";
  const output = await (await setup()).renders(failure(message));
  assert.equal(output.stderr, `ha_error: ${message}\n`);
  assert.equal(output.exitCode, 1);
});

test('- reads the template from standard input', async () => {
  const { run, ha, sent } = await setup();
  ha.events = [result('a')];
  const output = await run(['-'], '{% if true %}\na\n{% endif %}\n');
  assert.equal(output.exitCode, 0, output.stderr);
  assert.equal(sent('render_template')?.['template'], '{% if true %}\na\n{% endif %}\n');
});

test('a missing or empty template is a usage_error before connecting', async () => {
  const { run, ha } = await setup();
  const outputs = await Promise.all([run([]), run(['-'], ''), run(['-'], ' \n'), run([''])]);
  for (const output of outputs) {
    assert.match(output.stderr, /^usage_error: /);
    assert.equal(output.exitCode & 0xff, 252);
  }
  assert.deepEqual(ha.urls, []);
});
