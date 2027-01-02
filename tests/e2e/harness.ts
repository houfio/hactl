import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../temp-dir.ts';

const cli = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));

interface RunOptions {
  readonly cwd?: string;
  readonly input?: string;
  readonly env?: Readonly<Record<string, string>>;
}

/** Starts the built program, for tests that act while it runs. */
export function start(args: readonly string[], { cwd, env }: RunOptions = {}) {
  const { E2E_FOLDER: folder, E2E_TOKEN: token, PATH } = process.env;
  // Without these the program would use the profiles of whoever runs the tests.
  assert.ok(folder && token, 'Run these tests with npm run test:e2e.');
  return spawn(process.execPath, [cli, ...args], {
    cwd,
    env: {
      ...process.env,
      XDG_CONFIG_HOME: folder,
      PATH: `${folder}:${PATH}`,
      HACTL_CONTEXT: 'e2e',
      HACTL_TOKEN: token,
      ...env
    }
  });
}

/** Runs the built program to its end, whatever the outcome. */
async function attempt(args: readonly string[], options: RunOptions = {}) {
  const child = start(args, options);
  child.stdin.end(options.input);
  const [stdout, stderr, [exitCode]] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, 'close')
  ]);
  return { stdout, stderr, exitCode: exitCode as number | null };
}

/** Runs a command that must succeed and returns its output. */
export async function hactl(args: readonly string[], options?: RunOptions): Promise<string> {
  const { stdout, stderr, exitCode } = await attempt(args, options);
  assert.equal(exitCode, 0, `hactl ${args.join(' ')}: ${stderr}`);
  return stdout;
}

/** Runs a command that must succeed and parses its JSON. */
export async function json<T = Record<string, unknown>>(
  args: readonly string[],
  options?: RunOptions
): Promise<T> {
  return JSON.parse(await hactl(args, options)) as T;
}

/** Runs a command that must fail and returns its diagnostic. */
export async function failure(args: readonly string[], options?: RunOptions): Promise<string> {
  const { stdout, stderr, exitCode } = await attempt(args, options);
  assert.notEqual(exitCode, 0, `hactl ${args.join(' ')} succeeded`);
  assert.equal(stdout, '');
  return stderr;
}

/** Repeats a check for up to ten seconds, for what HA does on its own time. */
export async function eventually(check: () => Promise<void>): Promise<void> {
  const end = performance.now() + 10_000;
  for (;;)
    try {
      // eslint-disable-next-line no-await-in-loop -- Each try follows the last.
      return await check();
    } catch (error) {
      if (performance.now() > end) throw error;
      // eslint-disable-next-line no-await-in-loop -- Each try follows the last.
      await delay(200);
    }
}

export const apply = (kind: string, id: string, document: unknown) =>
  json(['apply', kind, id, '--file', '-'], { input: JSON.stringify(document) });

export interface SyncRow {
  readonly kind: string;
  readonly id: string;
  readonly operation?: string;
  readonly local?: string;
  readonly remote?: string;
  readonly newId?: string;
}

/** An empty sync workspace of the e2e context. */
export async function workspace() {
  const cwd = await tempDir();
  await hactl(['context', 'use', 'e2e', '--project'], { cwd });
  return {
    cwd,
    sync: (...args: string[]) => json<SyncRow[]>(['sync', ...args], { cwd }),
    write: async (path: string, content: string) => {
      const file = join(cwd, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }
  };
}
