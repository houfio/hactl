import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '@stricli/core';
import { app } from '../src/app.ts';
import type { HactlContext } from '../src/context.ts';
import type { Keychain } from '../src/keychain/index.ts';
import type { ToolResult } from '../src/run.ts';
import { Secret } from '../src/secret.ts';
import type { Connect } from '../src/socket.ts';
import type { SshRunner } from '../src/ssh.ts';
import type { HttpStream } from '../src/stream.ts';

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

interface RunOptions {
  readonly home: string;
  readonly stdin?: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly keychain?: Keychain;
  readonly tokenInput?: string;
  readonly fetch?: FakeFetch;
  readonly ssh?: FakeSsh;
  readonly ha?: FakeHa;
  readonly httpStream?: HttpStream;
  readonly stdoutClosed?: () => Promise<void>;
  readonly onInterrupt?: HactlContext['onInterrupt'];
  readonly binary?: string;
  readonly platform?: string;
  readonly now?: Date;
}

export interface RunResult {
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

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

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

/**
 * Plays HA's side of the WebSocket API: auth with `token`, then answers each command from
 * `results`, or with `success: false` from `failures`. `mode` simulates broken servers.
 */
export class FakeHa {
  readonly urls: string[] = [];
  readonly sent: Record<string, unknown>[] = [];
  token = 'abc.def.ghi';
  results: Record<string, unknown> = {};
  failures: Record<string, string | { code: string; message: string; translation_key?: string }> =
    {};
  /** Runs when a command arrives, before it is answered. */
  onCommand: (command: string, message?: Record<string, unknown>) => void = () => undefined;
  /** Sends an event to the subscriber. */
  emit: (event: unknown) => void = () => undefined;
  /** Drops the connection. */
  drop: () => void = () => undefined;
  mode: 'normal' | 'refuse' | 'silent' | 'garbage' = 'normal';
  /** The events of `render_template`, sent after its result. */
  events: unknown[] = [];
  /** The first event of `system_log/subscribe_raw`. */
  logs: string[] = [];
  pong = true;
  /** Runs once the first log event is delivered. */
  onLogs: () => void = () => undefined;
  closes = 0;

  connect: Connect = (url, events) => {
    this.urls.push(url);
    const later = (action: () => void) => void Promise.resolve().then(action);
    const reply = (message: unknown) => later(() => events.received(JSON.stringify(message)));
    this.drop = () => events.closed('connection reset');
    if (this.mode === 'refuse') {
      later(() => events.closed('connect ECONNREFUSED'));
    } else if (this.mode === 'garbage') {
      later(() => events.received('<html>'));
    } else if (this.mode === 'normal') {
      reply({ type: 'auth_required', ha_version: '2026.11.3' });
    }
    return {
      send: (data) => {
        const message = JSON.parse(data) as Record<string, unknown>;
        this.sent.push(message);
        if (message['type'] === 'auth') {
          reply({ type: message['access_token'] === this.token ? 'auth_ok' : 'auth_invalid' });
          return;
        }
        const command = String(message['type']);
        const id = message['id'];
        this.onCommand(command, message);
        const failure = this.failures[command];
        if (failure !== undefined) {
          reply({
            id,
            type: 'result',
            success: false,
            error: typeof failure === 'string' ? { code: 'x', message: failure } : failure
          });
        } else if (command === 'ping') {
          if (this.pong) {
            reply({ id, type: 'pong' });
          }
        } else if (command === 'system_log/subscribe_raw') {
          this.emit = (event) => events.received(JSON.stringify({ id, type: 'event', event }));
          reply({ id, type: 'result', success: true, result: null });
          reply({ id, type: 'event', event: this.logs });
          later(() => later(() => this.onLogs()));
        } else if (command === 'render_template') {
          reply({ id, type: 'result', success: true, result: null });
          for (const event of this.events) {
            reply({ id, type: 'event', event });
          }
        } else if (command === 'subscribe_events') {
          this.emit = (event) => events.received(JSON.stringify({ id, type: 'event', event }));
          reply({ id, type: 'result', success: true, result: null });
        } else if (command in this.results) {
          reply({ id, type: 'result', success: true, result: this.results[command] });
        } else {
          reply({
            id,
            type: 'result',
            success: false,
            error: { code: 'unknown_command', message: 'Unknown command.' }
          });
        }
      },
      close: () => {
        this.closes += 1;
      }
    };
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
    now: options.now === undefined ? () => new Date() : () => options.now as Date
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

/** HA's answers to the registry and state commands, from `tests/fixtures/ha`. */
export async function haFixtures(): Promise<Record<string, unknown>> {
  const read = async (file: string): Promise<unknown> =>
    JSON.parse(await readFile(new URL(`fixtures/ha/${file}.json`, import.meta.url), 'utf8'));
  const [states, entities, devices, areas, floors, labels, services, entries] = await Promise.all(
    [
      'states',
      'entity_registry',
      'device_registry',
      'area_registry',
      'floor_registry',
      'label_registry',
      'services',
      'config_entries'
    ].map(read)
  );
  return {
    get_states: states,
    'config/entity_registry/list': entities,
    'config/device_registry/list': devices,
    'config/area_registry/list': areas,
    'config/floor_registry/list': floors,
    'config/label_registry/list': labels,
    get_services: services,
    'config_entries/get': entries,
    // The registry list omits aliases; get_entries has none by default.
    'config/entity_registry/get_entries': {}
  };
}
