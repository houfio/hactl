import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KeychainUnavailableError } from '../src/core/errors.ts';
import { contextEntry, tokenState } from '../src/local/entry.ts';
import { FakeKeychain } from './helpers.ts';

test('the entry drops a trailing slash from the url and leaves out an absent ssh', () => {
  assert.deepEqual(
    contextEntry(
      { name: 'home-c', mode: 'read-only', url: 'https://c.example//' },
      { token: { token: 'missing' }, selection: undefined }
    ),
    {
      name: 'home-c',
      mode: 'read-only',
      url: 'https://c.example',
      token: 'missing'
    }
  );
});

test('the entry keeps SSH settings as stored', () => {
  const entry = contextEntry(
    {
      name: 'home-b',
      mode: 'read-only',
      url: 'https://b.example/',
      ssh: { target: 'lex@server', install: 'docker', container: 'ha' }
    },
    {
      token: { token: 'set', auth: 'token' },
      selection: { name: 'home-b', source: 'project', path: '/p/.hactl.json' }
    }
  );
  assert.deepEqual(entry, {
    name: 'home-b',
    mode: 'read-only',
    url: 'https://b.example',
    ssh: { target: 'lex@server', install: 'docker', container: 'ha' },
    token: 'set',
    auth: 'token',
    active: { source: 'project', path: '/p/.hactl.json' }
  });
});

test('only the selected context with an environment token bypasses the keychain', async () => {
  const keychain = new FakeKeychain();
  const calls: string[] = [];
  keychain.get = async (name) => {
    calls.push(name);
    throw new KeychainUnavailableError('no keychain', 'n/a');
  };
  const env = { HACTL_CONTEXT: 'a', HACTL_TOKEN: 'x.y' };
  const deps = { keychain, env, scrubToken: () => {} };
  assert.deepEqual(await tokenState(deps, 'a'), { token: 'env', auth: 'token' });
  assert.deepEqual(calls, []);
  assert.deepEqual(await tokenState(deps, 'b'), { token: 'unknown' });
  assert.deepEqual(await tokenState({ ...deps, env: { HACTL_TOKEN: 'x.y' } }, 'a'), {
    token: 'unknown'
  });
  assert.deepEqual(calls, ['b', 'a']);
});
