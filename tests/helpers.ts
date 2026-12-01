import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '@stricli/core';
import { app } from '../src/app.ts';
import type { HactlContext } from '../src/context.ts';
import type { Keychain } from '../src/keychain/index.ts';
import { Secret } from '../src/secret.ts';

export function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'hactl-test-'));
}

export class FakeKeychain implements Keychain {
  readonly tokens = new Map<string, string>();

  get = async (context: string): Promise<Secret | undefined> => {
    const value = this.tokens.get(context);
    return value === undefined ? undefined : new Secret(value);
  };

  set = async (context: string, token: Secret): Promise<void> => {
    this.tokens.set(context, token.reveal());
  };

  delete = async (context: string): Promise<void> => {
    this.tokens.delete(context);
  };
}

export interface RunOptions {
  readonly home: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly keychain?: Keychain;
  readonly tokenInput?: string;
}

export interface RunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly json: () => unknown;
}

/** Runs the real command tree against a fake context. */
export async function hactl(args: readonly string[], options: RunOptions): Promise<RunResult> {
  let stdout = '';
  let stderr = '';
  const proc: {
    stdout: { write: (s: string) => void };
    stderr: { write: (s: string) => void };
    exitCode?: number | string | null;
  } = {
    stdout: { write: (text) => (stdout += text) },
    stderr: { write: (text) => (stderr += text) }
  };
  const context: HactlContext = {
    process: proc,
    env: options.env ?? {},
    cwd: options.cwd ?? options.home,
    homedir: options.home,
    keychain: options.keychain ?? new FakeKeychain(),
    readToken: async () => options.tokenInput ?? ''
  };
  await run(app, args, { ...context, process: proc });
  return { stdout, stderr, exitCode: Number(proc.exitCode ?? 0), json: () => JSON.parse(stdout) };
}

/** Writes an executable shell script and returns its folder, for use on PATH. */
export async function fakeTool(name: string, script: string): Promise<string> {
  const folder = await tempDir();
  const path = join(folder, name);
  await writeFile(path, `#!/bin/sh\n${script}`);
  await chmod(path, 0o755);
  return folder;
}
