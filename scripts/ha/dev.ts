import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectWebSocket } from '../../src/ha/socket.ts';
import { openHa } from '../../src/ha/websocket.ts';
import { Secret } from '../../src/local/secret.ts';
import { fixedLogin } from '../../src/local/session.ts';
import { instanceName, removeInstance, startInstance } from './instance.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const name = instanceName('dev');

async function longLivedToken(url: URL, accessToken: string): Promise<string> {
  const session = await openHa(connectWebSocket, {
    context: { name: 'local', url: url.origin, mode: 'read-write' },
    ...fixedLogin(new Secret(accessToken), 'token')
  });
  try {
    const request = { client_name: `hactl-dev-${randomUUID()}`, lifespan: 365 };
    return String(await session.send('auth/long_lived_access_token', request));
  } finally {
    session.close();
  }
}

async function configureLocal(url: URL, signIn: () => Promise<string>): Promise<void> {
  const env = { ...process.env, HACTL_CONTEXT: 'local', HACTL_TOKEN: '' };
  const runContext = (args: string[], input?: string) => {
    const result = spawnSync(process.execPath, [join(root, 'src/cli.ts'), 'context', ...args], {
      env: args[0] === 'list' ? { ...env, HACTL_CONTEXT: '' } : env,
      input,
      encoding: 'utf8'
    });
    if (result.error) throw result.error;
    if (
      result.status !== 0 &&
      !(args[0] === 'verify' && /^(unauthorized|token_missing):/.test(result.stderr))
    ) {
      throw new Error(result.stderr.trim() || 'Local context setup failed.');
    }
    return result;
  };
  const profiles = JSON.parse(runContext(['list']).stdout) as {
    name: string;
    url: string;
    ssh?: { container?: string };
  }[];
  const local = profiles.find((profile) => profile.name === 'local');
  // The loopback port can change when the container is recreated.
  const marker = join(root, '.cache', 'dev-ha-url');
  if (
    local &&
    ((local.ssh && local.ssh.container !== name) ||
      (local.url !== url.origin &&
        (!existsSync(marker) || local.url !== readFileSync(marker, 'utf8'))))
  ) {
    throw new Error(
      'The local context may belong to another installation. If it is left over from this one, run hactl context delete local and try again.'
    );
  }
  runContext(['set', 'local', '--url', url.origin, ...(local ? [] : ['--mode', 'read-write'])]);
  mkdirSync(join(root, '.cache'), { recursive: true });
  writeFileSync(marker, url.origin);
  if (runContext(['verify']).status !== 0) {
    runContext(['login', 'local', '--token'], await longLivedToken(url, await signIn()));
    if (runContext(['verify']).status !== 0) throw new Error('The new local token was rejected.');
    console.log('Updated the local token in the OS keychain.');
  }
  console.log(
    'Verified local over HTTP and WebSocket. Use HACTL_CONTEXT=local with HACTL_TOKEN unset.'
  );
}

async function up(keyPath: string | undefined): Promise<void> {
  const { url, ssh, signIn } = await startInstance(name, keyPath);
  await configureLocal(url, signIn);
  console.log(`HA_URL=${url.origin}\nHA_CONTAINER=${name}`);
  if (ssh)
    console.log(
      `HA_SSH=ssh://root@127.0.0.1:${ssh.port}\nHA_SSH_KNOWN_HOST=[127.0.0.1]:${ssh.port} ${ssh.hostKey}`
    );
}

const argv = process.argv.slice(2);
const action = argv[0];
const keyPath = action === 'up' && argv.length === 3 && argv[1] === '--ssh' ? argv[2] : undefined;
try {
  if ((action !== 'up' && action !== 'down') || argv.length !== (keyPath === undefined ? 1 : 3)) {
    throw new Error('Usage: node scripts/ha/dev.ts <up [--ssh <public-key-file>] | down>');
  }
  if (action === 'up') await up(keyPath);
  else {
    removeInstance(name);
    console.log('Local Home Assistant removed.');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Local Home Assistant setup failed.');
  console.error(`For Home Assistant logs, run docker logs ${name}.`);
  process.exitCode = 1;
}
