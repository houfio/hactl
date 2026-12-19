import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const image = 'ghcr.io/home-assistant/home-assistant:2026.12.2';
const root = fileURLToPath(new URL('../', import.meta.url));
const name = `hactl-dev-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`;
const sidecar = `${name}-ssh`;
const sidecarImage = 'alpine:3';
const username = 'hactl-dev';

function docker(...args: string[]): string {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  }).trim();
}

/** The engine socket to mount at /var/run/docker.sock, plus whether the engine is Podman. */
function engineSocket(): { socket: string; podman: boolean } {
  try {
    const info = JSON.parse(docker('info', '--format', 'json')) as {
      host?: { remoteSocket?: { path?: string } };
    };
    const socket = info.host?.remoteSocket?.path;
    if (socket?.startsWith('unix://')) {
      return { socket: socket.slice('unix://'.length), podman: true };
    }
  } catch {
    // Docker exposes no remoteSocket; the default path is correct there.
  }
  return { socket: '/var/run/docker.sock', podman: false };
}

function sidecarExists(): boolean {
  return docker('ps', '-a', '-q', '--filter', `name=^/${sidecar}$`) !== '';
}

function readPublicKey(path: string): string {
  const key = readFileSync(path, 'utf8').trim();
  if (!/^(ssh|ecdsa|sk)-\S+ \S+/.test(key) || key.includes('\n')) {
    throw new Error(`${path} does not look like a single SSH public key.`);
  }
  return key;
}

const sidecarScript = `set -e
apk add -q --no-cache openssh-server docker-cli
ssh-keygen -A >/dev/null
mkdir -p /root/.ssh
printf '%s\\n' "$AUTHORIZED_KEY" > /root/.ssh/authorized_keys
chmod 700 /root/.ssh
chmod 600 /root/.ssh/authorized_keys
exec /usr/sbin/sshd -D -e`;

async function ensureSidecar(key: string | undefined): Promise<void> {
  if (!sidecarExists()) {
    if (key === undefined) return;
    const { socket, podman } = engineSocket();
    docker(
      'create',
      '--name',
      sidecar,
      '--publish',
      '127.0.0.1::22',
      // Podman machine enforces SELinux; without this the socket connect is denied.
      ...(podman ? ['--security-opt', 'label=disable'] : []),
      '--volume',
      `${socket}:/var/run/docker.sock`,
      '-e',
      `AUTHORIZED_KEY=${key}`,
      sidecarImage,
      'sh',
      '-c',
      sidecarScript
    );
  }
  if (docker('inspect', '-f', '{{.State.Running}}', sidecar) !== 'true') {
    docker('start', sidecar);
  }
  const end = performance.now() + 120_000;
  for (;;) {
    try {
      docker('exec', sidecar, 'pidof', 'sshd');
      break;
    } catch {
      if (performance.now() > end) {
        throw new Error(`Timed out waiting for ${sidecar}; run docker logs ${sidecar}.`);
      }
      // eslint-disable-next-line no-await-in-loop -- The next readiness probe waits for the last to finish.
      await delay(1000);
    }
  }
  if (key !== undefined) {
    docker(
      'exec',
      '-e',
      `AUTHORIZED_KEY=${key}`,
      sidecar,
      'sh',
      '-c',
      'mkdir -p /root/.ssh && (grep -qxF "$AUTHORIZED_KEY" /root/.ssh/authorized_keys 2>/dev/null || printf \'%s\\n\' "$AUTHORIZED_KEY" >> /root/.ssh/authorized_keys)'
    );
  }
}

function sidecarLines(): string {
  const host = docker('port', sidecar, '22/tcp').split(':').pop();
  const hostKey = docker('exec', sidecar, 'cat', '/etc/ssh/ssh_host_ed25519_key.pub');
  return `\nHA_SSH=ssh://root@127.0.0.1:${host}\nHA_SSH_KNOWN_HOST=[127.0.0.1]:${host} ${hostKey}`;
}

async function pendingOnboarding(url: URL): Promise<Set<string>> {
  const end = performance.now() + 180_000;
  /* eslint-disable no-await-in-loop -- The next readiness probe waits for the last to finish. */
  while (performance.now() < end) {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000)
    }).catch(() => undefined);
    await response?.body?.cancel();
    if (response?.ok) return new Set();
    if (response?.headers.get('location') === '/onboarding.html') {
      const status = await fetch(new URL('/api/onboarding', url), {
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      });
      if (!status.ok) throw new Error(`/api/onboarding returned HTTP ${status.status}.`);
      const steps = (await status.json()) as { step: string; done: boolean }[];
      return new Set(steps.filter(({ done }) => !done).map(({ step }) => step));
    }
    await delay(1000);
  }
  /* eslint-enable no-await-in-loop */
  throw new Error('Timed out waiting for Home Assistant.');
}

async function post(url: URL, path: string, body: object, token?: string): Promise<unknown> {
  const form = body instanceof URLSearchParams;
  const response = await fetch(new URL(path, url), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers: {
      ...(form ? {} : { 'content-type': 'application/json' }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` })
    },
    body: form ? body : JSON.stringify(body)
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${path} returned HTTP ${response.status}.`);
  }
  return response.json();
}

async function createOwner(url: URL, clientId: string, password: string): Promise<string> {
  const user = (await post(url, '/api/onboarding/users', {
    name: 'hactl Dev',
    username,
    password,
    client_id: clientId,
    language: 'en'
  })) as { auth_code: string };
  return user.auth_code;
}

async function login(url: URL, clientId: string, password: string): Promise<string> {
  const flow = (await post(url, '/auth/login_flow', {
    client_id: clientId,
    redirect_uri: clientId,
    handler: ['homeassistant', null]
  })) as { flow_id: string };
  const result = (await post(url, `/auth/login_flow/${flow.flow_id}`, {
    client_id: clientId,
    username,
    password
  })) as { result?: string };
  if (!result.result)
    throw new Error('Could not log in to the fixture. Run npm run dev:down to reset it.');
  return result.result;
}

async function authenticate(url: URL, password: string, pending: Set<string>): Promise<string> {
  const clientId = url.href;
  const code = await (pending.has('user')
    ? createOwner(url, clientId, password)
    : login(url, clientId, password));
  const session = (await post(
    url,
    '/auth/token',
    new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: clientId
    })
  )) as { access_token: string };
  const token = session.access_token;
  if (pending.has('core_config')) {
    await post(url, '/api/onboarding/core_config', {}, token);
  }
  if (pending.has('analytics')) {
    await post(url, '/api/onboarding/analytics', {}, token);
  }
  if (pending.has('integration')) {
    await post(
      url,
      '/api/onboarding/integration',
      { client_id: clientId, redirect_uri: clientId },
      token
    );
  }
  return longLivedToken(url, token);
}

async function longLivedToken(url: URL, token: string): Promise<string> {
  const endpoint = new URL('/api/websocket', url);
  endpoint.protocol = 'ws:';
  const socket = new WebSocket(endpoint);
  try {
    return await new Promise<string>((resolve, reject) => {
      const signal = AbortSignal.timeout(10_000);
      const fail = () => reject(new Error('Home Assistant WebSocket token creation failed.'));
      signal.addEventListener('abort', fail, { once: true });
      socket.addEventListener('error', fail, { once: true });
      socket.addEventListener('close', fail, { once: true });
      socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(String(data)) as {
          type?: string;
          id?: number;
          success?: boolean;
          result?: unknown;
        };
        switch (message.type) {
          case 'auth_required':
            socket.send(JSON.stringify({ type: 'auth', access_token: token }));
            break;
          case 'auth_ok':
            socket.send(
              JSON.stringify({
                id: 1,
                type: 'auth/long_lived_access_token',
                client_name: `hactl-dev-${randomUUID()}`,
                lifespan: 365
              })
            );
            break;
          case 'auth_invalid':
            fail();
            break;
          case 'result':
            if (message.id === 1) {
              if (message.success && typeof message.result === 'string') resolve(message.result);
              else fail();
            }
            break;
        }
      });
    });
  } finally {
    socket.close();
  }
}

async function configureLocal(url: URL, password: string): Promise<void> {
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
  // The fixture's loopback port can change when the container is recreated.
  const marker = join(root, '.cache', 'dev-ha-url');
  if (
    local &&
    ((local.ssh && local.ssh.container !== name) ||
      (local.url !== url.origin &&
        (!existsSync(marker) || local.url !== readFileSync(marker, 'utf8'))))
  ) {
    throw new Error(
      'The local context belongs to another installation. Reserve the name "local" for this fixture.'
    );
  }
  const pending = await pendingOnboarding(url);
  runContext(['set', 'local', '--url', url.origin, ...(local ? [] : ['--mode', 'read-write'])]);
  mkdirSync(join(root, '.cache'), { recursive: true });
  writeFileSync(marker, url.origin);
  if (runContext(['verify']).status !== 0) {
    runContext(['login', 'local', '--token'], await authenticate(url, password, pending));
    if (runContext(['verify']).status !== 0) throw new Error('The new local token was rejected.');
    console.log('Updated the local token in the OS keychain.');
  }
  console.log(
    'Verified local over HTTP and WebSocket. Use HACTL_CONTEXT=local with HACTL_TOKEN unset.'
  );
}

async function main(action: 'up' | 'down', keyPath: string | undefined): Promise<void> {
  const key = keyPath === undefined ? undefined : readPublicKey(keyPath);
  const [currentImage, state] = docker(
    'ps',
    '-a',
    '--filter',
    `name=^/${name}$`,
    '--format',
    '{{.Image}} {{.State}}'
  ).split(' ');
  if (action === 'down' || currentImage !== image) {
    if (currentImage) docker('rm', '-fv', name);
    if (sidecarExists()) docker('rm', '-fv', sidecar);
  }
  if (action === 'down') {
    console.log('Local Home Assistant removed.');
    return;
  }
  if (currentImage !== image) {
    docker('create', '--name', name, '--publish', '127.0.0.1::8123', '--volume', '/config', image);
    docker('cp', `${join(root, 'scripts/dev-ha')}/.`, `${name}:/config`);
  }
  if (currentImage !== image || state !== 'running') docker('start', name);
  await ensureSidecar(key);
  const url = new URL(`http://${docker('port', name, '8123/tcp')}`);
  // The Docker ID is stable for this fixture across restarts and needs no credentials file.
  const password = createHash('sha256')
    .update(docker('inspect', '-f', '{{.Id}}', name))
    .digest('base64url');
  const ssh = sidecarExists() ? sidecarLines() : '';
  await configureLocal(url, password);
  console.log(`HA_URL=${url.origin}\nHA_CONTAINER=${name}${ssh}`);
}

const argv = process.argv.slice(2);
const action = argv[0];
const keyPath = action === 'up' && argv.length === 3 && argv[1] === '--ssh' ? argv[2] : undefined;
try {
  if ((action !== 'up' && action !== 'down') || argv.length !== (keyPath === undefined ? 1 : 3)) {
    throw new Error('Usage: node scripts/dev-ha.ts <up [--ssh <public-key-file>] | down>');
  }
  await main(action, keyPath);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Local Home Assistant setup failed.');
  console.error(`For Home Assistant logs, run docker logs ${name}.`);
  process.exitCode = 1;
}
