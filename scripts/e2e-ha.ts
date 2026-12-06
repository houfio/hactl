import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const image = 'ghcr.io/home-assistant/home-assistant:2026.11.3';
const root = fileURLToPath(new URL('../', import.meta.url));
const name = `hactl-e2e-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`;
const runtime = join(root, '.e2e');
const envFile = join(runtime, 'ha.env');

function docker(...args: string[]): string {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  }).trim();
}

async function request(url: URL, path: string, options?: RequestInit): Promise<Response> {
  return fetch(new URL(path, url), {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(5000)
  });
}

async function waitFor(url: URL, path: string, token?: string): Promise<void> {
  const end = Date.now() + 180_000;
  /* eslint-disable no-await-in-loop -- The next readiness probe waits for the last to finish. */
  while (Date.now() < end) {
    const response = await request(
      url,
      path,
      token === undefined
        ? {}
        : {
            headers: { authorization: `Bearer ${token}` }
          }
    ).catch(() => undefined);
    if (response !== undefined) {
      await response.body?.cancel();
      if (response.ok) return;
      if (token !== undefined && response.status === 401) {
        throw new Error('Home Assistant rejected the fixture token. Run npm run e2e:ha:reset.');
      }
    }
    await delay(1000);
  }
  /* eslint-enable no-await-in-loop */
  throw new Error(`Timed out waiting for ${path}. Check docker logs ${name}.`);
}

async function post(url: URL, path: string, body: object, token?: string): Promise<unknown> {
  const form = body instanceof URLSearchParams;
  const response = await request(url, path, {
    method: 'POST',
    headers: {
      ...(form ? {} : { 'content-type': 'application/json' }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` })
    },
    body: form ? body : JSON.stringify(body)
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${path} returned HTTP ${response.status}. Check docker logs ${name}.`);
  }
  return response.json();
}

async function onboard(url: URL): Promise<string> {
  const clientId = `${url.origin}/`;
  await waitFor(url, '/api/onboarding');
  const user = (await post(url, '/api/onboarding/users', {
    name: 'hactl E2E',
    username: 'hactl-e2e',
    password: randomBytes(24).toString('base64url'),
    client_id: clientId,
    language: 'en'
  })) as { auth_code: string };
  const session = (await post(
    url,
    '/auth/token',
    new URLSearchParams({
      grant_type: 'authorization_code',
      code: user.auth_code,
      client_id: clientId
    })
  )) as { access_token: string };
  const token = session.access_token;
  await post(url, '/api/onboarding/core_config', {}, token);
  await post(url, '/api/onboarding/analytics', {}, token);
  await post(
    url,
    '/api/onboarding/integration',
    { client_id: clientId, redirect_uri: clientId },
    token
  );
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
                client_name: 'hactl-e2e',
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

async function storedToken(): Promise<string | undefined> {
  try {
    return parseEnv(await readFile(envFile, 'utf8'))['HACTL_E2E_TOKEN'] || undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function main(action: string | undefined): Promise<void> {
  if (action !== 'up' && action !== 'down' && action !== 'reset') {
    throw new Error('Usage: node scripts/e2e-ha.ts <up|down|reset>');
  }
  let state = docker('ps', '-a', '--filter', `name=^/${name}$`, '--format', '{{.State}}');
  if (action === 'down') {
    if (state === 'running') docker('stop', name);
    console.log('Local Home Assistant stopped.');
    return;
  }

  let token = await storedToken();
  if (action === 'reset' || state === '') {
    await rm(envFile, { force: true });
    token = undefined;
  }
  if (state !== '' && token === undefined) {
    docker('rm', '-fv', name);
    state = '';
  }
  if (state === '') {
    docker('create', '--name', name, '--publish', '127.0.0.1::8123', '--volume', '/config', image);
    docker('cp', `${join(root, 'tests/fixtures/local-ha')}/.`, `${name}:/config`);
  }
  if (state !== 'running') docker('start', name);

  const url = new URL(`http://${docker('port', name, '8123/tcp')}`);
  token ??= await onboard(url);
  await waitFor(url, '/api/states/input_boolean.hactl_test', token);
  await mkdir(runtime, { recursive: true, mode: 0o700 });
  const temp = `${envFile}.tmp`;
  await writeFile(
    temp,
    [
      `HACTL_E2E_URL=${url.origin}`,
      `HACTL_E2E_TOKEN=${token}`,
      `HACTL_E2E_CONTAINER=${name}`,
      ''
    ].join('\n'),
    { mode: 0o600 }
  );
  await rename(temp, envFile);
  console.log(`Local Home Assistant is ready at ${url.origin} (${name}). Credentials: .e2e/ha.env`);
}

try {
  await main(process.argv[2]);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Local Home Assistant setup failed.');
  process.exitCode = 1;
}
