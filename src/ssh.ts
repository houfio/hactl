import type { ContextDefinition } from './contexts.ts';
import { SshFailedError, SshNotConfiguredError } from './errors.ts';
import { redactText } from './redact.ts';
import { findOnPath, runTool, runToolBytes, type ToolBytesResult, type ToolResult } from './run.ts';
import type { Secret } from './secret.ts';

/** Runs one remote command; any exit code comes back as is, so callers can tell ssh's own 255 apart. */
export type SshRunner = (target: string, command: string) => Promise<ToolResult>;

/** The byte-capable variant for transfers, whose input and output are not text. */
export type SshBytesRunner = (
  target: string,
  command: string,
  input?: Uint8Array
) => Promise<ToolBytesResult>;

/** `ssh` exits with 255 when it fails itself, as opposed to the remote command failing. */
const sshFailure = 255;

function sshArgs(target: string, command: string): readonly string[] {
  return [
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'ConnectTimeout=10',
    '--',
    target,
    command
  ];
}

export function createSshRunner(env: Readonly<Record<string, string | undefined>>): SshRunner {
  return async (target, command) => {
    const path = await findOnPath('ssh', env);
    if (path === undefined) {
      throw new SshFailedError(`ssh to ${target} failed: \`ssh\` was not found on PATH`);
    }
    return runTool(path, sshArgs(target, command), env);
  };
}

export function createSshBytesRunner(
  env: Readonly<Record<string, string | undefined>>
): SshBytesRunner {
  return async (target, command, input) => {
    const path = await findOnPath('ssh', env);
    if (path === undefined) {
      throw new SshFailedError(`ssh to ${target} failed: \`ssh\` was not found on PATH`);
    }
    return runToolBytes(path, sshArgs(target, command), env, input);
  };
}

/** Quotes a value for a POSIX remote shell. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function requireSshTarget(context: ContextDefinition): string {
  if (context.ssh === undefined) {
    throw new SshNotConfiguredError(
      `context "${context.name}" has no SSH target`,
      `Run \`hactl ctx set ${context.name} --ssh <target>\`.`
    );
  }
  return context.ssh;
}

/** Turns ssh's own failure (exit 255) into `ssh_failed`; other codes are the remote command's. */
function checkSshResult(
  result: { readonly code: number; readonly stderr: string },
  target: string,
  token?: Secret
): void {
  if (result.code !== sshFailure) {
    return;
  }
  const reason = redactText(result.stderr.trim().split('\n').at(-1) ?? '', token);
  const hostKey = /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/.test(
    result.stderr
  );
  throw new SshFailedError(
    `ssh to ${target} failed${reason === '' ? '' : `: ${reason}`}`,
    hostKey
      ? `Verify the host key and accept it with \`ssh ${target}\` first.`
      : `Set up key-based login for \`ssh ${target}\`.`
  );
}

/** Runs `command` on `target`, failing with `ssh_failed` when ssh itself fails. */
export async function runRemote(
  ssh: SshRunner,
  target: string,
  command: string,
  token?: Secret
): Promise<ToolResult> {
  const result = await ssh(target, command);
  checkSshResult(result, target, token);
  return result;
}

/** The byte-capable variant of {@link runRemote}; `input` goes to the remote command's stdin. */
export async function runRemoteBytes(
  ssh: SshBytesRunner,
  target: string,
  command: string,
  input?: Uint8Array,
  token?: Secret
): Promise<ToolBytesResult> {
  const result = await ssh(target, command, input);
  checkSshResult(result, target, token);
  return result;
}
