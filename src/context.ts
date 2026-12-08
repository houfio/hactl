import { homedir } from 'node:os';
import { isSea } from 'node:sea';
import { text } from 'node:stream/consumers';
import type { CommandContext } from '@stricli/core';
import { createKeychain, type Keychain } from './keychain/index.ts';
import { connectWebSocket, type Connect } from './socket.ts';
import {
  createSshBytesRunner,
  createSshRunner,
  type SshBytesRunner,
  type SshRunner
} from './ssh.ts';
import { openHttpStream, type HttpStream } from './stream.ts';
import { readTokenInput } from './token-input.ts';
import { jsonText } from './util.ts';

interface Output {
  readonly write: (text: string) => void;
}

/** Injected so tests can fake everything outside a command's arguments. */
export interface HactlContext extends CommandContext {
  readonly process: {
    readonly stdout: Output;
    readonly stderr: Output;
    /** Stricli only assigns this when unset, so a command's success code (e.g. drift) survives. */
    exitCode?: number | string | null;
  };
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly homedir: string;
  readonly keychain: Keychain;
  readonly readToken: () => Promise<string>;
  /** All of standard input. */
  readonly readStdin: () => Promise<string>;
  readonly fetch: typeof fetch;
  readonly ssh: SshRunner;
  readonly sshBytes: SshBytesRunner;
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
  readonly now: () => Date;
}

export function buildProcessContext(): HactlContext {
  return {
    process: { stdout: process.stdout, stderr: process.stderr },
    env: process.env,
    cwd: process.cwd(),
    homedir: homedir(),
    keychain: createKeychain(process.platform, process.env),
    readToken: () => readTokenInput(process.stdin, process.stderr),
    readStdin: () => text(process.stdin),
    fetch: globalThis.fetch,
    ssh: createSshRunner(process.env),
    sshBytes: createSshBytesRunner(process.env),
    connect: connectWebSocket,
    httpStream: openHttpStream,
    stdoutClosed: () =>
      new Promise((resolve) => {
        // Without a listener, writing to a closed pipe would crash.
        process.stdout.on('error', (error: NodeJS.ErrnoException) => {
          if (error.code !== 'EPIPE') {
            throw error;
          }
          resolve();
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
    now: () => new Date()
  };
}

export function printJson(context: HactlContext, value: unknown): void {
  context.process.stdout.write(jsonText(value));
}
