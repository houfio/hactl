import { spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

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

export interface ToolBytesResult {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: string;
}

/** Secrets only ever travel through `input` (stdin), never through `args`; HACTL_TOKEN stays out of the child's environment. */
export function runToolBytes(
  path: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  input?: Uint8Array
): Promise<ToolBytesResult> {
  return new Promise((resolve, reject) => {
    const { HACTL_TOKEN: _token, ...childEnv } = env;
    const child = spawn(path, args, { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    let stderr = '';
    let stdinError = false;
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', reject);
    child.stdin.on('error', () => {
      stdinError = true;
    });
    child.on('close', (code) => {
      if (code === 0 && stdinError) {
        resolve({
          code: 1,
          stdout: Buffer.concat(stdout),
          stderr: 'could not write to the tool stdin'
        });
      } else {
        resolve({ code: code ?? 1, stdout: Buffer.concat(stdout), stderr });
      }
    });
    if (input === undefined) {
      child.stdin.destroy();
    } else {
      child.stdin.end(input);
    }
  });
}

export async function runTool(
  path: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  input?: string
): Promise<ToolResult> {
  const result = await runToolBytes(
    path,
    args,
    env,
    input === undefined ? undefined : Buffer.from(input, 'utf8')
  );
  return { code: result.code, stdout: result.stdout.toString('utf8'), stderr: result.stderr };
}
