import type { ContextDefinition } from './contexts.ts';
import { SshFailedError, SshNotConfiguredError } from './errors.ts';
import { findOnPath, runTool, type ToolResult } from './run.ts';

/** Runs one remote command; any exit code comes back as is, so callers can tell ssh's own 255 apart. */
export type SshRunner = (target: string, command: string) => Promise<ToolResult>;

/** `ssh` exits with 255 when it fails itself, as opposed to the remote command failing. */
const sshFailure = 255;

export function sshArgs(target: string, command: string): readonly string[] {
  return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', target, command];
}

export function createSshRunner(env: Readonly<Record<string, string | undefined>>): SshRunner {
  return async (target, command) => {
    const path = await findOnPath('ssh', env);
    if (path === undefined) {
      throw new SshFailedError(
        '`ssh` was not found on PATH',
        'Install the OpenSSH client and make sure `ssh` is on PATH.'
      );
    }
    return runTool(path, sshArgs(target, command), env);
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
      `Set one with \`hactl ctx set ${context.name} --ssh <target>\`.`
    );
  }
  return context.ssh;
}

/** Runs `command` on `target`, failing with `ssh_failed` when ssh itself fails. */
export async function runRemote(
  ssh: SshRunner,
  target: string,
  command: string
): Promise<ToolResult> {
  const result = await ssh(target, command);
  if (result.code !== sshFailure) {
    return result;
  }
  const reason = result.stderr.trim().split('\n').at(-1) ?? '';
  const hostKey = /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/.test(
    result.stderr
  );
  throw new SshFailedError(
    `ssh to ${target} failed${reason === '' ? '' : `: ${reason}`}`,
    hostKey
      ? `Ask the user to connect once with \`ssh ${target}\` and verify the host key; hactl never accepts a key itself.`
      : `Check that \`ssh ${target}\` logs in without a password prompt (key login or an agent).`
  );
}
