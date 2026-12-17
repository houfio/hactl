import { SshFailedError, SshNotConfiguredError } from '../core/errors.ts';
import type { ContextDefinition } from '../local/contexts.ts';
import { findOnPath, runTool, type ToolResult } from './run.ts';

/** Runs one remote command; any exit code comes back as is, so callers can tell ssh's own 255 apart. */
export type SshRunner = (
  target: string,
  command: string,
  input?: Uint8Array
) => Promise<ToolResult>;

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
  return async (target, command, input) => {
    const path = await findOnPath('ssh', env);
    if (path === undefined) {
      throw new SshFailedError(`ssh to ${target} failed: \`ssh\` was not found on PATH`);
    }
    return runTool(path, sshArgs(target, command), env, input);
  };
}

/** Quotes a value for a POSIX remote shell. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export interface ConfigScope {
  readonly target: string;
  readonly install: ContextDefinition['install'];
}

export function configScope(context: ContextDefinition): ConfigScope {
  return { target: requireSshTarget(context), install: context.install };
}

export function remoteCommand(scope: ConfigScope, script: string): string {
  const wrapped = `sh -c ${shellQuote(script)}`;
  return scope.install.type === 'docker'
    ? `docker exec -i ${shellQuote(scope.install.container)} ${wrapped}`
    : wrapped;
}

export const configRoot = 'root=$(realpath /config 2>/dev/null) || exit 5';

export function requireSshTarget(context: ContextDefinition): string {
  if (context.ssh === undefined) {
    throw new SshNotConfiguredError(
      `context "${context.name}" has no SSH target`,
      `Run \`hactl context set ${context.name} --ssh <target>\`.`
    );
  }
  return context.ssh;
}

/** Turns ssh's own failure (exit 255) into `ssh_failed`; other codes are the remote command's. */
function checkSshResult(
  result: { readonly code: number; readonly stderr: string },
  target: string
): void {
  if (result.code !== sshFailure) {
    return;
  }
  const reason = result.stderr.trim().split('\n').at(-1) ?? '';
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
  input?: Uint8Array
): Promise<ToolResult> {
  const result = await ssh(target, command, input);
  checkSshResult(result, target);
  return result;
}
