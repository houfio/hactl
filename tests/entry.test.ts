import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KeychainUnavailableError } from '../src/core/errors.ts';
import { contextEntry, tokenState } from '../src/local/entry.ts';
import type { Keychain } from '../src/local/keychain/index.ts';
import { FakeKeychain } from './helpers.ts';

test('the entry drops a trailing slash from the url and leaves out an absent ssh', () => {
  assert.deepEqual(
    contextEntry(
      { name: 'home-c', url: 'https://c.example//', install: { type: 'haos' } },
      { token: 'missing', selection: undefined }
    ),
    {
      name: 'home-c',
      url: 'https://c.example',
      install: { type: 'haos' },
      token: 'missing'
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
    { token: 'set', selection: { name: 'home-b', source: 'project', path: '/p/.hactl.json' } }
  );
  assert.deepEqual(entry, {
    name: 'home-b',
    url: 'https://b.example',
    install: { type: 'docker', container: 'ha' },
    ssh: 'lex@server',
    token: 'set',
    active: { source: 'project', path: '/p/.hactl.json' }
  });
});

test('a context is active only when the selection names it', () => {
  const definition = { name: 'a', url: 'https://a.example', install: { type: 'haos' } } as const;
  const selection = { name: 'a', source: 'global', path: '/g/config.json' } as const;
  assert.deepEqual(contextEntry(definition, { token: 'set', selection }).active, {
    source: 'global',
    path: '/g/config.json'
  });
  const other = contextEntry(definition, { token: 'set', selection: { ...selection, name: 'b' } });
  assert.ok(!('active' in other));
});

test('an environment selection shows active without a path', () => {
  const definition = { name: 'a', url: 'https://a.example', install: { type: 'haos' } } as const;
  const entry = contextEntry(definition, {
    token: 'env',
    selection: { name: 'a', source: 'env' }
  });
  assert.deepEqual(entry.active, { source: 'env' });
});

test('token state is set or missing from the keychain', async () => {
  const keychain = new FakeKeychain();
  keychain.tokens.set('a', 'x.y');
  assert.equal(await tokenState(keychain, {}, 'a'), 'set');
  assert.equal(await tokenState(keychain, {}, 'b'), 'missing');
});

test('token state is env when HACTL_TOKEN applies to the context, without a keychain call', async () => {
  const failing = {
    has: async () => {
      throw new KeychainUnavailableError('no keychain', 'n/a');
    }
  } as unknown as Keychain;
  const env = { HACTL_CONTEXT: 'a', HACTL_TOKEN: 'x.y' };
  assert.equal(await tokenState(failing, env, 'a'), 'env');
  assert.equal(await tokenState(failing, env, 'b'), 'unknown');
  assert.equal(await tokenState(failing, { HACTL_TOKEN: 'x.y' }, 'a'), 'unknown');
});

test('token state is unknown on any keychain error', async () => {
  const failing = {
    has: async () => {
      throw new KeychainUnavailableError('no keychain', 'n/a');
    }
  } as unknown as Keychain;
  assert.equal(await tokenState(failing, {}, 'a'), 'unknown');
});
