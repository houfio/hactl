import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '@stricli/core';
import { app } from '../src/app.ts';
import type { HactlContext } from '../src/context.ts';
import type { Keychain } from '../src/keychain/index.ts';
import type { ToolResult } from '../src/run.ts';
import { Secret } from '../src/secret.ts';
import type { SshRunner } from '../src/ssh.ts';

export function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'hactl-test-'));
}

export class FakeKeychain implements Keychain {
  readonly tokens = new Map<string, string>();

  get = async (context: string): Promise<Secret | undefined> => {
    const value = this.tokens.get(context);
    return value === undefined ? undefined : new Secret(value);
  };

  has = async (context: string): Promise<boolean> => this.tokens.has(context);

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
  readonly fetch?: FakeFetch;
  readonly ssh?: FakeSsh;
}

export interface RunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly json: () => unknown;
}

export interface RecordedRequest {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/** Answers every request with `respond`; with none set, every request fails like a refused connection. */
export class FakeFetch {
  readonly requests: RecordedRequest[] = [];
  respond: (request: RecordedRequest) => Response | Promise<Response> = () => {
    throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
  };

  fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = { url: String(input), init };
    this.requests.push(request);
    return this.respond(request);
  }) as typeof fetch;
}

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Answers each remote command from `respond`; unmatched commands exit 0 with no output. */
export class FakeSsh {
  readonly calls: { readonly target: string; readonly command: string }[] = [];
  respond: (command: string) => Partial<ToolResult> = () => ({});

  run: SshRunner = async (target, command) => {
    this.calls.push({ target, command });
    return { code: 0, stdout: '', stderr: '', ...this.respond(command) };
  };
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
    readToken: async () => options.tokenInput ?? '',
    fetch: (options.fetch ?? new FakeFetch()).fetch,
    ssh: (options.ssh ?? new FakeSsh()).run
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
