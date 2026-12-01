import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeState, contextEntry, tokenState } from '../src/entry.ts';
import { KeychainUnavailableError } from '../src/errors.ts';
import type { Keychain } from '../src/keychain/index.ts';
import { FakeKeychain } from './helpers.ts';

test('the entry drops a trailing slash from the url and leaves out an absent ssh', () => {
  assert.deepEqual(
    contextEntry(
      { name: 'home-c', url: 'https://c.example//', install: { type: 'haos' } },
      { token: 'missing', active: false }
    ),
    {
      name: 'home-c',
      url: 'https://c.example',
      install: { type: 'haos' },
      token: 'missing',
      active: false
    }
  );
});

test('the entry keeps the install object and ssh as stored', () => {
  const entry = contextEntry(
    {
      name: 'home-b',
      url: 'https://b.example/',
      install: { type: 'docker', container: 'ha' },
      ssh: 'lex@server'
    },
    { token: 'set', active: { source: 'env' } }
  );
  assert.deepEqual(entry, {
    name: 'home-b',
    url: 'https://b.example',
    install: { type: 'docker', container: 'ha' },
    ssh: 'lex@server',
    token: 'set',
    active: { source: 'env' }
  });
});

test('active state for each source', () => {
  assert.deepEqual(activeState({ value: 'a', source: 'flag' }, 'a'), { source: 'flag' });
  assert.deepEqual(activeState({ value: 'a', source: 'env' }, 'a'), { source: 'env' });
  assert.deepEqual(activeState({ value: 'a', source: 'project', path: '/p/.hactl.json' }, 'a'), {
    source: 'project',
    path: '/p/.hactl.json'
  });
  assert.deepEqual(activeState({ value: 'a', source: 'global', path: '/g/config.json' }, 'a'), {
    source: 'global',
    path: '/g/config.json'
  });
  assert.equal(activeState({ value: 'a', source: 'global', path: '/g' }, 'b'), false);
  assert.equal(activeState({ value: undefined, source: 'default' }, 'a'), false);
});

test('token state is set or missing from the keychain', async () => {
  const keychain = new FakeKeychain();
  keychain.tokens.set('a', 'x.y');
  assert.equal(await tokenState(keychain, 'a'), 'set');
  assert.equal(await tokenState(keychain, 'b'), 'missing');
});

test('token state is unknown on any keychain error', async () => {
  const failing = {
    has: async () => {
      throw new KeychainUnavailableError('no keychain', 'n/a');
    }
  } as unknown as Keychain;
  assert.equal(await tokenState(failing, 'a'), 'unknown');
});
