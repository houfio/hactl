import { homedir } from 'node:os';
import { isSea } from 'node:sea';
import type { CommandContext } from '@stricli/core';
import { createKeychain, type Keychain } from './keychain/index.ts';
import { connectWebSocket, type Connect } from './socket.ts';
import { createSshRunner, type SshRunner } from './ssh.ts';
import { readTokenInput } from './token-input.ts';

export interface Output {
  readonly write: (text: string) => void;
}

/** Injected so tests can fake everything outside a command's arguments. */
export interface HactlContext extends CommandContext {
  readonly process: { readonly stdout: Output; readonly stderr: Output };
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly homedir: string;
  readonly keychain: Keychain;
  readonly readToken: () => Promise<string>;
  readonly fetch: typeof fetch;
  readonly ssh: SshRunner;
  readonly connect: Connect;
  /** Path of the running release binary, or undefined when running from source. */
  readonly binary: string | undefined;
  /** `<os>-<arch>`, as in the release asset names. */
  readonly platform: string;
}

export function buildProcessContext(): HactlContext {
  return {
    process: { stdout: process.stdout, stderr: process.stderr },
    env: process.env,
    cwd: process.cwd(),
    homedir: homedir(),
    keychain: createKeychain(process.platform, process.env),
    readToken: () => readTokenInput(process.stdin, process.stderr),
    fetch: globalThis.fetch,
    ssh: createSshRunner(process.env),
    connect: connectWebSocket,
    binary: isSea() ? process.execPath : undefined,
    platform: `${process.platform}-${process.arch}`
  };
}

export function printJson(context: HactlContext, value: unknown): void {
  context.process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
