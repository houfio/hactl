import { setTimeout as delay } from 'node:timers/promises';

const username = 'hactl-dev';

/** Repeats `probe` until it gives a value. */
export async function waitFor<T>(
  what: string,
  seconds: number,
  probe: () => T | undefined | Promise<T | undefined>
): Promise<T> {
  const end = performance.now() + seconds * 1000;
  /* eslint-disable no-await-in-loop -- Each probe follows the last. */
  while (performance.now() < end) {
    const result = await probe();
    if (result !== undefined) return result;
    await delay(200);
  }
  /* eslint-enable no-await-in-loop */
  throw new Error(`Timed out waiting for ${what}.`);
}

/** Waits until Home Assistant answers and returns its unfinished onboarding steps. */
export const pendingSteps = (url: URL): Promise<Set<string>> =>
  waitFor('Home Assistant', 180, async () => {
    const options = { redirect: 'manual', signal: AbortSignal.timeout(5000) } as const;
    const response = await fetch(url, options).catch(() => undefined);
    await response?.body?.cancel();
    if (response?.ok) return new Set();
    if (response?.headers.get('location') !== '/onboarding.html') return undefined;
    const status = await fetch(new URL('/api/onboarding', url), options);
    if (!status.ok) throw new Error(`/api/onboarding returned HTTP ${status.status}.`);
    const steps = (await status.json()) as { step: string; done: boolean }[];
    return new Set(steps.filter(({ done }) => !done).map(({ step }) => step));
  });

/** Signs in, finishing onboarding first when needed. The access token lasts 30 minutes. */
export async function signIn(url: URL, password: string, pending: Set<string>): Promise<string> {
  const client = { client_id: url.href, redirect_uri: url.href };
  async function post<T>(path: string, body: object, token?: string): Promise<T> {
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
    return (await response.json()) as T;
  }

  async function createOwner(): Promise<string> {
    const owner = { name: 'hactl Dev', username, password, language: 'en' };
    const { auth_code: code } = await post<{ auth_code: string }>('/api/onboarding/users', {
      ...owner,
      client_id: client.client_id
    });
    return code;
  }

  async function logIn(): Promise<string> {
    const flow = await post<{ flow_id: string }>('/auth/login_flow', {
      ...client,
      handler: ['homeassistant', null]
    });
    const { result } = await post<{ result?: string }>(`/auth/login_flow/${flow.flow_id}`, {
      client_id: client.client_id,
      username,
      password
    });
    if (!result) throw new Error('Could not log in. Run npm run dev:down to reset the instance.');
    return result;
  }

  const code = await (pending.has('user') ? createOwner() : logIn());
  const grant = { grant_type: 'authorization_code', code, client_id: client.client_id };
  const { access_token: token } = await post<{ access_token: string }>(
    '/auth/token',
    new URLSearchParams(grant)
  );
  for (const step of ['core_config', 'analytics', 'integration'])
    // eslint-disable-next-line no-await-in-loop -- Home Assistant finishes onboarding in this order.
    if (pending.has(step)) await post(`/api/onboarding/${step}`, client, token);
  return token;
}
