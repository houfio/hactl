import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  instanceLog,
  instanceName,
  readPublicKey,
  removeInstance,
  startInstance
} from '../../scripts/ha-instance.ts';
import { hactl } from './harness.ts';

const name = instanceName('e2e');
const cache = fileURLToPath(new URL('../../.cache/', import.meta.url));
let folder: string | undefined;

/** One fresh Home Assistant for all files. Nothing touches the user's profiles, keychain or SSH files. */
async function prepare(): Promise<void> {
  // A crashed run can leave its instance behind.
  removeInstance(name);
  folder = await mkdtemp(join(tmpdir(), 'hactl-e2e-'));
  const key = join(folder, 'key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
  const { url, ssh, token } = await startInstance(name, readPublicKey(`${key}.pub`));
  const config = join(folder, 'ssh-config');
  await writeFile(join(folder, 'known-hosts'), `[127.0.0.1]:${ssh!.port} ${ssh!.hostKey}\n`);
  await writeFile(
    config,
    `Host e2e
  HostName 127.0.0.1
  Port ${ssh!.port}
  User root
  IdentityFile ${key}
  IdentitiesOnly yes
  UserKnownHostsFile ${join(folder, 'known-hosts')}
`
  );
  const client = execFileSync('which', ['ssh'], { encoding: 'utf8' }).trim();
  // OpenSSH ignores HOME, so only a wrapper can point it at other configuration.
  await writeFile(join(folder, 'ssh'), `#!/bin/sh\nexec ${client} -F '${config}' "$@"\n`, {
    mode: 0o755
  });
  // The runner passes its environment on to every test file.
  Object.assign(process.env, { E2E_FOLDER: folder, E2E_TOKEN: await token() });
  const connection = ['--url', url.origin, '--ssh', 'e2e', '--install', 'docker'];
  await hactl([
    'context',
    'set',
    'e2e',
    '--mode',
    'read-write',
    ...connection,
    '--container',
    name
  ]);
  await hactl(['context', 'set', 'guarded', '--mode', 'read-only', '--url', url.origin]);
}

export const globalSetup = () =>
  prepare().catch(async (error: unknown) => {
    // The runner skips the teardown when the setup fails.
    await globalTeardown();
    throw error;
  });

/** Keeps the log of Home Assistant, the only trace left once its container is gone. */
export async function globalTeardown(): Promise<void> {
  await mkdir(cache, { recursive: true });
  await writeFile(join(cache, 'e2e-ha.log'), instanceLog(name));
  removeInstance(name);
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
}
