import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { type } from 'arktype';
import { ctxRoutes } from '../src/commands/ctx/index.ts';
import { getRoutes } from '../src/commands/get/index.ts';
import { settingsSchema } from '../src/settings.ts';

const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');

test("the README's example .hactl.json passes the settings schema", () => {
  const section = readme.slice(readme.indexOf('### Project file'));
  const example = /```json\n([\s\S]*?)```/.exec(section)?.[1];
  assert.ok(example !== undefined, 'no json example in the Project file section');
  assert.equal(settingsSchema(JSON.parse(example)) instanceof type.errors, false);
});

test('the README documents every ctx subcommand', () => {
  for (const subcommand of ctxRoutes.getAllEntries().map((entry) => entry.name.original)) {
    assert.ok(readme.includes(`hactl ctx ${subcommand}`), `missing hactl ctx ${subcommand}`);
  }
});

test('the README documents every error code', async () => {
  const source = await readFile(new URL('../src/errors.ts', import.meta.url), 'utf8');
  const codes = [...source.matchAll(/readonly code = '([a-z_]+)'/g)].map((match) => match[1]);
  assert.ok(codes.length > 0);
  for (const code of codes) {
    assert.ok(readme.includes(`| \`${code}\``), `missing ${code}`);
  }
});

test('the README documents every get subcommand', () => {
  for (const subcommand of getRoutes.getAllEntries().map((entry) => entry.name.original)) {
    assert.ok(readme.includes(`hactl get ${subcommand}`), `missing hactl get ${subcommand}`);
  }
});

test('the README documents call and its flags', () => {
  for (const text of [
    'hactl call',
    '--entity',
    '--area',
    '--device',
    '--data',
    '--response',
    '--wait'
  ]) {
    assert.ok(readme.includes(text), `missing ${text}`);
  }
});
