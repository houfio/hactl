import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const image = 'ghcr.io/home-assistant/home-assistant:2026.12.0';
const root = fileURLToPath(new URL('../', import.meta.url));
const name = `hactl-dev-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`;
const username = 'hactl-dev';

function docker(...args: string[]): string {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  }).trim();
}

async function pendingOnboarding(url: URL): Promise<Set<string>> {
  const end = Date.now() + 180_000;
  /* eslint-disable no-await-in-loop -- The next readiness probe waits for the last to finish. */
  while (Date.now() < end) {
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

async function authenticate(url: URL, password: string): Promise<string> {
  const clientId = url.href;
  const pending = await pendingOnboarding(url);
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

async function main(action: string | undefined): Promise<void> {
  if (action !== 'up' && action !== 'down') {
    throw new Error('Usage: node scripts/dev-ha.ts <up|down>');
  }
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
  }
  if (action === 'down') {
    console.log('Local Home Assistant removed.');
    return;
  }
  if (currentImage !== image) {
    docker('create', '--name', name, '--publish', '127.0.0.1::8123', '--volume', '/config', image);
    docker('cp', join(root, 'scripts/dev-ha.yaml'), `${name}:/config/configuration.yaml`);
  }
  if (currentImage !== image || state !== 'running') docker('start', name);
  const url = new URL(`http://${docker('port', name, '8123/tcp')}`);
  // The Docker ID is stable for this fixture across restarts and needs no credentials file.
  const password = createHash('sha256')
    .update(docker('inspect', '-f', '{{.Id}}', name))
    .digest('base64url');
  const token = await authenticate(url, password);
  console.log(`HA_URL=${url.origin}\nHA_CONTAINER=${name}\nHACTL_TOKEN=${token}`);
}

try {
  await main(process.argv[2]);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Local Home Assistant setup failed.');
  console.error(`For Home Assistant logs, run docker logs ${name}.`);
  process.exitCode = 1;
}
