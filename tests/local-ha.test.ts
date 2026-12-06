import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const url = process.env['HACTL_E2E_URL'];
const token = process.env['HACTL_E2E_TOKEN'];
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const entity = 'input_boolean.hactl_test';

test(
  'built CLI authenticates, lists states and changes a real Home Assistant entity',
  {
    skip:
      !url && !token ? 'Run npm run e2e:ha:up && npm run test:e2e to use the local fixture' : false,
    timeout: 60_000
  },
  async (t) => {
    assert.ok(url && token, 'Set both HACTL_E2E_URL and HACTL_E2E_TOKEN');
    const folder = await mkdtemp(join(tmpdir(), 'hactl-local-ha-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const env = {
      ...process.env,
      XDG_CONFIG_HOME: folder,
      HACTL_CONTEXT: 'local-ha',
      HACTL_TOKEN: token
    };
    function hactl(...args: string[]): unknown {
      const result = spawnSync(process.execPath, [cli, ...args], {
        cwd: folder,
        env,
        encoding: 'utf8',
        timeout: 15_000
      });
      assert.ifError(result.error);
      assert.equal(
        result.status,
        0,
        `${args.join(' ')}: ${result.stderr.replaceAll(env.HACTL_TOKEN, '[REDACTED]')}`
      );
      return JSON.parse(result.stdout);
    }

    hactl(
      'ctx',
      'set',
      'local-ha',
      '--url',
      url,
      '--install',
      'docker',
      '--container',
      process.env['HACTL_E2E_CONTAINER'] ?? 'homeassistant'
    );
    assert.deepEqual(hactl('ctx', 'verify'), { http: true, websocket: true });

    const setSwitch = (state: 'on' | 'off') =>
      hactl('call', `input_boolean.turn_${state}`, '--entity', entity, '--wait', '0');
    setSwitch('off');
    const states = hactl('get', 'entities', '--domain', 'input_boolean') as {
      id: string;
      state: string;
    }[];
    assert.equal(states.find(({ id }) => id === entity)?.state, 'off');

    try {
      setSwitch('on');
      const actual = hactl('get', 'entities', entity) as { id: string; state: string };
      assert.equal(actual.id, entity);
      assert.equal(actual.state, 'on');
    } finally {
      setSwitch('off');
    }
  }
);
