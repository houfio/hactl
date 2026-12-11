import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeHa, FakeKeychain, FakeSsh, hactl, tempDir } from './helpers.ts';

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
