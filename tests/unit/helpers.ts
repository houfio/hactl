import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { run } from '../../src/cli/app.ts';
import { tokenScrubbedOutput, type HactlContext } from '../../src/cli/context.ts';
import { sha256 } from '../../src/core/util.ts';
import type { ToolResult } from '../../src/ha/run.ts';
import type { ConfigScope, SshRunner } from '../../src/ha/ssh.ts';
import type { HttpStream } from '../../src/ha/stream.ts';
import { tarBytes } from '../../src/ha/tar.ts';
import type { Keychain } from '../../src/local/keychain/index.ts';
import { Secret } from '../../src/local/secret.ts';
import { tempDir } from '../temp-dir.ts';
import { FakeHa, HaStore, loadHaData, type HaData } from './fake-ha.ts';

/** Runs timers 50 times faster for one test, keeping their order. */
export function speedUp(t: TestContext): void {
  const real = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback: () => void, ms = 0) =>
    real(callback, ms / 50)
  );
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

interface RunOptions {
  readonly home: string;
  readonly stdin?: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly keychain?: Keychain;
  readonly tokenInput?: string;
  readonly openBrowser?: (url: string) => Promise<void>;
  readonly fetch?: FakeFetch;
  readonly ssh?: FakeSsh;
  readonly ha?: FakeHa;
  readonly httpStream?: HttpStream;
  readonly stdoutClosed?: () => Promise<void>;
  readonly onInterrupt?: HactlContext['onInterrupt'];
  readonly binary?: string;
  readonly platform?: string;
  readonly now?: Temporal.Instant;
}

interface RunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly json: () => unknown;
}

interface RecordedRequest {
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

/** Answers each remote command from `respond`; unmatched commands exit 0 with no output. */
export class FakeSsh {
  readonly calls: {
    readonly target: string;
    readonly command: string;
    readonly input?: Uint8Array;
  }[] = [];
  respond: (command: string) => Partial<{ code: number; stdout: string; stderr: string }> =
    () => ({});
  respondBytes: (command: string, input?: Uint8Array) => Partial<ToolResult> = () => ({});

  run: SshRunner = async (target, command, input) => {
    this.calls.push({ target, command, ...(input === undefined ? {} : { input }) });
    // The tar upload carries stdin; the tree export is the one no-input binary read.
    if (input !== undefined || command.includes('tar -cf -')) {
      return { code: 0, stdout: Buffer.alloc(0), stderr: '', ...this.respondBytes(command, input) };
    }
    const r = this.respond(command);
    return { code: 0, stderr: '', ...r, stdout: Buffer.from(r.stdout ?? '', 'utf8') };
  };
}

export interface Setup {
  readonly home: string;
  readonly keychain: FakeKeychain;
  readonly ha: FakeHa;
  readonly fetch: FakeFetch;
  readonly ssh: FakeSsh;
  readonly store: HaStore;
  /** Runs hactl; `input` is stdin for --file -. */
  readonly run: (
    args: readonly string[],
    input?: string,
    options?: { env?: Record<string, string | undefined>; now?: Temporal.Instant; cwd?: string }
  ) => Promise<RunResult>;
}

interface SetupOptions {
  readonly mode?: 'read-only' | 'read-write';
  /** Full context list; the single-context fields are ignored when given. */
  readonly contexts?: readonly Record<string, unknown>[];
  readonly ssh?: ConfigScope;
  readonly name?: string;
  readonly url?: string;
  /** Set to also configure a project selection file in the workspace dir. */
  readonly data?: HaData;
}

/** A temp home with one context + token, a stateful HA, and a `run` shortcut. */
export async function setup(options: SetupOptions = {}): Promise<Setup> {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  const name = options.name ?? 'home';
  const context = {
    name,
    url: options.url ?? 'https://ha.example',
    mode: options.mode ?? 'read-write',
    ssh: options.ssh
  };
  const contexts = options.contexts ?? [context];
  await writeFile(join(folder, 'contexts.json'), JSON.stringify({ contexts }));
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: name }));
  const keychain = new FakeKeychain();
  const store = new HaStore(options.data ?? (await loadHaData()));
  const ha = new FakeHa(store);
  keychain.tokens.set(name, ha.token);
  const fetch = new FakeFetch();
  fetch.respond = (request) => {
    const handled = store.http(request.url, request.init);
    if (handled !== undefined) {
      return handled;
    }
    throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
  };
  const ssh = new FakeSsh();
  const runHactl = async (
    args: readonly string[],
    input?: string,
    overrides?: { env?: Record<string, string | undefined>; now?: Temporal.Instant; cwd?: string }
  ): Promise<RunResult> =>
    hactl(args, {
      home,
      keychain,
      ha,
      fetch,
      ssh,
      ...(input === undefined ? {} : { stdin: input }),
      ...(overrides?.env === undefined ? {} : { env: overrides.env }),
      ...(overrides?.now === undefined ? {} : { now: overrides.now }),
      ...(overrides?.cwd === undefined ? {} : { cwd: overrides.cwd })
    });
  return { home, keychain, ha, fetch, ssh, store, run: runHactl };
}

/** An empty folder for a workspace of `context`, named in the folder above it to keep it empty. */
export async function syncFolder(context = 'home'): Promise<string> {
  const project = await tempDir();
  await writeFile(join(project, '.hactl.json'), JSON.stringify({ context }));
  const folder = join(project, 'ha');
  await mkdir(folder);
  return folder;
}

/** Runs the real command tree against a fake context. */
export async function hactl(args: readonly string[], options: RunOptions): Promise<RunResult> {
  let stdout = '';
  let stderr = '';
  const proc = tokenScrubbedOutput({
    stdout: { write: (text: string) => (stdout += text) },
    stderr: { write: (text: string) => (stderr += text) }
  });
  const context: HactlContext = {
    process: proc,
    scrubToken: proc.scrubToken,
    env: options.env ?? {},
    cwd: options.cwd ?? options.home,
    homedir: options.home,
    keychain: options.keychain ?? new FakeKeychain(),
    readToken: async () => options.tokenInput ?? '',
    openBrowser:
      options.openBrowser ??
      (async () => {
        throw new Error('no browser expected');
      }),
    readStdin: async () => options.stdin ?? '',
    fetch: (options.fetch ?? new FakeFetch()).fetch,
    ssh: (options.ssh ?? new FakeSsh()).run,
    connect: (options.ha ?? new FakeHa()).connect,
    httpStream:
      options.httpStream ??
      (async () => {
        throw new Error('no log stream expected');
      }),
    stdoutClosed: options.stdoutClosed ?? (() => new Promise(() => undefined)),
    onInterrupt: options.onInterrupt ?? (() => () => undefined),
    binary: options.binary,
    platform: options.platform ?? 'linux-x64',
    now:
      options.now === undefined
        ? () => Temporal.Now.instant()
        : () => options.now as Temporal.Instant
  };
  const exitCode = await run(args, context);
  return { stdout, stderr, exitCode, json: () => JSON.parse(stdout) };
}

/** Writes an executable shell script and returns its folder, for use on PATH. */
export async function fakeTool(name: string, script: string): Promise<string> {
  const folder = await tempDir();
  const path = join(folder, name);
  await writeFile(path, `#!/bin/sh\n${script}`);
  await chmod(path, 0o755);
  return folder;
}

/** HA's answers to the registry and state commands, from `tests/fixtures/ha`. */
export async function haFixtures(): Promise<Record<string, unknown>> {
  const data = await loadHaData();
  return {
    get_states: data.states,
    'config/entity_registry/list': data.entities,
    'config/device_registry/list': data.devices,
    'config/area_registry/list': data.areas,
    'config/floor_registry/list': data.floors,
    'config/label_registry/list': data.labels,
    get_services: data.services,
    'config_entries/get': data.entries,
    // The registry list omits aliases; get_entries has none by default.
    'config/entity_registry/get_entries': {}
  };
}

interface RemoteComponent {
  readonly manifestOut: string;
  readonly archive: Buffer;
  readonly hash: string;
}

/** The remote script answers for a live component tree of `files` (path → content). */
export function remoteComponent(files: Record<string, string>): RemoteComponent {
  const entries = Object.keys(files)
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .map((path) => ({
      path,
      bytes: Buffer.from(files[path]!, 'utf8')
    }));
  const manifestOut =
    entries
      .map((entry) => `${sha256(entry.bytes)} ${entry.bytes.length} ${entry.path}`)
      .join('\n') + (entries.length === 0 ? '' : '\n');
  const hash = sha256(entries.map((entry) => `${sha256(entry.bytes)}  ${entry.path}\n`).join(''));
  const archive = tarBytes(entries);
  return { manifestOut, archive, hash };
}

/** Queues the answers to manifest calls (text ssh) in call order; the tree export is a binary call. */
export const answerManifests = (
  ssh: FakeSsh,
  ...answers: Partial<{ code: number; stdout: string; stderr: string }>[]
): void => {
  const queue = [...answers];
  ssh.respond = () => queue.shift() ?? {};
};

/** A local source tree of `files` under a temp dir. */
export async function tree(files: Record<string, string>): Promise<string> {
  const root = await tempDir();
  await Promise.all(
    Object.entries(files).map(async ([path, content]) => {
      const file = join(root, ...path.split('/'));
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(file, content);
    })
  );
  return root;
}
