import { spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { KeychainUnavailableError } from '../errors.ts';

/** The first executable `tool` in `PATH` order. */
export async function findOnPath(
  tool: string,
  env: Readonly<Record<string, string | undefined>>
): Promise<string | undefined> {
  const candidates = (env['PATH'] ?? '')
    .split(delimiter)
    .filter((folder) => folder !== '')
    .map((folder) => join(folder, tool));
  const executable = await Promise.all(
    candidates.map((candidate) =>
      access(candidate, constants.X_OK).then(
        () => true,
        () => false
      )
    )
  );
  return candidates[executable.indexOf(true)];
}

export interface ToolResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a keychain tool. Secrets only ever travel through `input` (stdin), never through `args`. */
export function runTool(
  path: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  input?: string
): Promise<ToolResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}

export function toolFailed(
  tool: string,
  action: string,
  result: ToolResult
): KeychainUnavailableError {
  const detail = result.stderr.trim();
  return new KeychainUnavailableError(
    `\`${tool}\` failed to ${action} (exit ${result.code}${detail === '' ? '' : `: ${detail}`})`,
    'Check that the keychain is unlocked and that hactl may use it, then try again.'
  );
}
