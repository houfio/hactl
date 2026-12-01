import { homedir } from 'node:os';
import type { CommandContext } from '@stricli/core';
import { createKeychain, type Keychain } from './keychain/index.ts';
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
}

export function buildProcessContext(): HactlContext {
  return {
    process: { stdout: process.stdout, stderr: process.stderr },
    env: process.env,
    cwd: process.cwd(),
    homedir: homedir(),
    keychain: createKeychain(process.platform, process.env),
    readToken: () => readTokenInput(process.stdin, process.stderr)
  };
}

export function printJson(context: HactlContext, value: unknown): void {
  context.process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
