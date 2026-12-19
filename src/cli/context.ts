import { homedir } from 'node:os';
import { isSea } from 'node:sea';
import { buffer, text } from 'node:stream/consumers';
import { jsonText } from '../core/util.ts';
import { connectWebSocket, type Connect } from '../ha/socket.ts';
import { createSshRunner, type SshRunner } from '../ha/ssh.ts';
import { openHttpStream, type HttpStream } from '../ha/stream.ts';
import { launchBrowser } from '../local/browser.ts';
import { createKeychain, type Keychain } from '../local/keychain/index.ts';
import { scrubText, Secret } from '../local/secret.ts';
import { readTokenInput } from '../local/token-input.ts';

interface Output {
  readonly write: (text: string) => void;
}

interface ProcessOutput {
  readonly stdout: Output;
  readonly stderr: Output;
  /** Replaces the token's value with `REDACTED` in everything written afterwards. */
  readonly scrubToken: (token: Secret) => void;
}

/** Output streams that scrub the active token once `resolveActiveContext` arms them. */
export function tokenScrubbedOutput(streams: {
  readonly stdout: Output;
  readonly stderr: Output;
}): ProcessOutput {
  let secrets = new Secret('');
  const wrap = (output: Output): Output => ({
    write: (line) => output.write(scrubText(line, secrets))
  });
  return {
    stdout: wrap(streams.stdout),
    stderr: wrap(streams.stderr),
    scrubToken: (token) => {
      secrets = new Secret('', [secrets, token]);
    }
  };
}

/** Injected so tests can fake everything outside a command's arguments. */
export interface HactlContext {
  readonly process: ProcessOutput;
  readonly scrubToken: ProcessOutput['scrubToken'];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly homedir: string;
  readonly keychain: Keychain;
  readonly readToken: () => Promise<string>;
  readonly openBrowser: (url: string) => Promise<void>;
  /** All of standard input. */
  readonly readStdin: (exact?: boolean) => Promise<string>;
  readonly fetch: typeof fetch;
  readonly ssh: SshRunner;
  readonly connect: Connect;
  readonly httpStream: HttpStream;
  /** Resolves when the reader of standard output closes it. */
  readonly stdoutClosed: () => Promise<void>;
  readonly onInterrupt: (listener: () => void) => () => void;
  /** Path of the running release binary, or undefined when running from source. */
  readonly binary: string | undefined;
  /** `<os>-<arch>`, as in the release asset names. */
  readonly platform: string;
  /** The current time; faked in tests for deterministic windows. */
  readonly now: () => Temporal.Instant;
}

export function buildProcessContext(): HactlContext {
  const scrubbed = tokenScrubbedOutput({ stdout: process.stdout, stderr: process.stderr });
  return {
    process: scrubbed,
    scrubToken: scrubbed.scrubToken,
    env: process.env,
    cwd: process.cwd(),
    homedir: homedir(),
    keychain: createKeychain(process.platform, process.env),
    readToken: () => readTokenInput(process.stdin, process.stderr),
    openBrowser: launchBrowser,
    readStdin: async (exact) =>
      exact
        ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
            await buffer(process.stdin)
          )
        : text(process.stdin),
    fetch: globalThis.fetch,
    ssh: createSshRunner(process.env),
    connect: connectWebSocket,
    httpStream: openHttpStream,
    stdoutClosed: () =>
      new Promise((resolve) => {
        process.stdout.on('error', (error: NodeJS.ErrnoException) => {
          if (error.code === 'EPIPE') {
            resolve();
          }
        });
      }),
    onInterrupt(listener) {
      process.on('SIGINT', listener);
      process.on('SIGTERM', listener);
      return () => {
        process.off('SIGINT', listener);
        process.off('SIGTERM', listener);
      };
    },
    binary: isSea() ? process.execPath : undefined,
    platform: `${process.platform}-${process.arch}`,
    now: () => Temporal.Now.instant()
  };
}

export function printJson(context: HactlContext, value: unknown): void {
  context.process.stdout.write(jsonText(value));
}
