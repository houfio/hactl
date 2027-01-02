import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tempDir } from '../temp-dir.ts';
import { saveAsHa } from './fake-ha.ts';
import { setup as baseSetup } from './helpers.ts';

const now = Temporal.Instant.from('2026-01-01T09:00:00.000Z');

export const automationConfig = {
  alias: 'Evening',
  trigger: [{ platform: 'state', entity_id: 'light.kitchen' }],
  action: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen' } }]
};

export const scriptConfig = {
  alias: 'Wake up',
  sequence: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen' } }]
};

export const sceneConfig = {
  name: 'Party',
  entities: { 'light.kitchen': { state: 'on' } }
};

export async function setup(configs?: Map<string, unknown>) {
  const env = await baseSetup({
    ssh: { target: 'lex@host', install: 'docker', container: 'ha' }
  });
  for (const [key, value] of configs ?? []) {
    env.store.configs.set(key, value as Record<string, unknown>);
  }
  const cwd = await tempDir();
  /** Command names (REST `METHOD url` or `ws <command>`) in the order HA saw them. */
  const events: string[] = [];
  const respond = env.fetch.respond;
  env.fetch.respond = (request) => {
    const editor = /\/api\/config\/(automation|script|scene)\/config\/(.+)$/.exec(request.url);
    const item = editor === null ? request.url : `${editor[1]}:${editor[2]}`;
    events.push(`${request.init?.method ?? 'GET'} ${item}`);
    return respond(request);
  };
  env.ha.onCommand = (command) => events.push(`ws ${command}`);
  const store = env.store as typeof env.store & { events: string[] };
  store.events = events;
  const run = (args: readonly string[], stdin?: string) => env.run(args, stdin, { cwd, now });
  return { run, ha: env.ha, fetch: env.fetch, ssh: env.ssh, cwd, home: env.home, store };
}

export const lockPath = (cwd: string) => join(cwd, 'hactl-lock.json');

export type LockItems = Record<string, Record<string, { hash: string; id?: string }>>;

/** The version-checked lock's `items` map. */
export const readLock = async (cwd: string): Promise<LockItems> => {
  const data = JSON.parse(await readFile(lockPath(cwd), 'utf8')) as {
    version?: number;
    items?: LockItems;
  };
  assert.equal(data.version, 1);
  return data.items ?? {};
};

/** A bare hash is a shorthand for a `{ hash }` lock entry. */
export const writeLock = (
  cwd: string,
  items: Record<string, Record<string, string | { hash: string; id?: string }>>
) =>
  writeFile(
    lockPath(cwd),
    JSON.stringify({
      version: 1,
      items: Object.fromEntries(
        Object.entries(items).map(([kind, ids]) => [
          kind,
          Object.fromEntries(
            Object.entries(ids).map(([id, entry]) => [
              id,
              typeof entry === 'string' ? { hash: entry } : entry
            ])
          )
        ])
      )
    })
  );

/** The lock's managed ids per kind, plus a shape check on the hashes. */
export const lockedIds = (lock: LockItems, kind: string): string[] => {
  for (const entry of Object.values(lock[kind] ?? {})) {
    assert.match(entry.hash, /^[0-9a-f]{64}$/);
  }
  return Object.keys(lock[kind] ?? {}).sort();
};

export const someHash = '0'.repeat(64);

export const scripts = (...ids: string[]) =>
  new Map(ids.map((id) => [`script:${id}`, saveAsHa('script', id, scriptConfig)]));

/** A workspace with two helper changes and an automation whose actions HA rejects. */
export async function invalidAutomationWorkspace(
  cwd: string,
  store: { configValidation: Record<string, unknown> }
): Promise<void> {
  store.configValidation['actions'] = {
    valid: false,
    error: "not a valid option at '[0].repeat.alias'",
    errors: [{ message: 'not a valid option', path: [0, 'repeat', 'alias'] }]
  };
  await mkdir(join(cwd, 'helpers'), { recursive: true });
  await writeFile(join(cwd, 'helpers', 'input_boolean.guest_mode.yaml'), 'name: Guest mode\n');
  await writeFile(
    join(cwd, 'helpers', 'input_number.level.yaml'),
    'name: Level\nmin: 0\nmax: 10\n'
  );
  await mkdir(join(cwd, 'automations'), { recursive: true });
  await writeFile(
    join(cwd, 'automations', 'bad.yaml'),
    'alias: Bad\ntriggers: []\nactions:\n  - repeat:\n      count: 2\n      sequence: []\n      alias: Misplaced\n  - action: light.turn_on\n    entity_id: light.nonexistent\n'
  );
  await writeLock(cwd, {});
}

export const script = (id: string, alias: string) =>
  saveAsHa('script', id, { alias, sequence: [] });

export const scriptRow = (id: string, rest: object) => ({ kind: 'script', id, ...rest });

/** Tracked scripts `mine`, `theirs` and `gone`, changed here, in HA and deleted in HA. */
export async function drifted() {
  const env = await setup(
    new Map(['mine', 'theirs', 'gone'].map((id) => [`script:${id}`, script(id, 'Old')]))
  );
  const pulled = await env.run(['sync', 'pull', 'script', 'mine', 'theirs', 'gone']);
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  const edit = (id: string, alias: string) =>
    writeFile(join(env.cwd, `scripts/${id}.yaml`), `alias: ${alias}\nsequence: []\n`);
  await edit('mine', 'Mine');
  env.store.configs.set('script:theirs', script('theirs', 'Theirs'));
  env.store.configs.delete('script:gone');
  const alias = (id: string) => env.store.configs.get(`script:${id}`)?.['alias'];
  return { ...env, edit, alias };
}

export async function renamedLamp() {
  const { run, cwd, store } = await setup();
  store.entities.push({
    entity_id: 'light.lamp',
    platform: 'hue',
    unique_id: 'lamp-1',
    id: 'e9',
    labels: [],
    aliases: []
  });
  const pulled = await run(['sync', 'pull', 'entity', 'light.lamp']);
  assert.equal(pulled.exitCode, 0, pulled.stderr);
  const record = store.entities.find((e) => e['id'] === 'e9')!;
  record['entity_id'] = 'light.reading_lamp';
  return { run, cwd, store };
}
