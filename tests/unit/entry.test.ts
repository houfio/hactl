import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KeychainUnavailableError } from '../../src/core/errors.ts';
import { contextEntry, effectiveAuth } from '../../src/local/entry.ts';
import { FakeKeychain } from './helpers.ts';

test('the entry drops a trailing slash from the url and leaves out an absent ssh', () => {
  assert.deepEqual(
    contextEntry(
      { name: 'home-c', mode: 'read-only', url: 'https://c.example//' },
      'missing',
      undefined
    ),
    {
      name: 'home-c',
      mode: 'read-only',
      url: 'https://c.example',
      auth: 'missing'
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
    'token',
    { name: 'home-b', source: 'project', path: '/p/.hactl.json' }
  );
  assert.deepEqual(entry, {
    name: 'home-b',
    mode: 'read-only',
    url: 'https://b.example',
    ssh: { target: 'lex@server', install: 'docker', container: 'ha' },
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
  assert.equal(await effectiveAuth(deps, 'a'), 'env');
  assert.deepEqual(calls, []);
  assert.equal(await effectiveAuth(deps, 'b'), 'unknown');
  assert.equal(await effectiveAuth({ ...deps, env: { HACTL_TOKEN: 'x.y' } }, 'a'), 'unknown');
  assert.deepEqual(calls, ['b', 'a']);
});
