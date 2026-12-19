import { once } from 'node:events';
import { createServer } from 'node:http';
import * as oauth from 'oauth4webapi';
import { ConfigError, TimeoutError, UnauthorizedError } from '../core/errors.ts';
import { endpoints, grant } from '../ha/oauth.ts';
import { runTool } from '../ha/run.ts';
import type { ContextDefinition } from './contexts.ts';
import { Secret } from './secret.ts';

export async function launchBrowser(url: string) {
  const tool = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const result = await runTool(tool, [url], process.env);
  if (result.code !== 0) throw new Error();
}

export interface BrowserEnv {
  readonly fetch: typeof fetch;
  readonly onInterrupt: (fn: () => void) => () => void;
  readonly scrubToken: (token: Secret) => void;
  readonly openBrowser: (url: string) => Promise<void>;
}

export async function browserLogin(context: ContextDefinition, deps: BrowserEnv, waitMs = 300_000) {
  const server = createServer();
  const ha = endpoints(context);
  const state = oauth.generateRandomState();
  const verifier = oauth.generateRandomCodeVerifier();
  deps.scrubToken(new Secret(verifier));
  const challenge = await oauth.calculatePKCECodeChallenge(verifier);
  const unavailable = new ConfigError(
    'cannot start browser login',
    `Run on the browser machine or use \`hactl context login ${context.name} --token\`.`
  );
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening').catch(() => {
      throw unavailable;
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw unavailable;
    const callback = new URL(`http://127.0.0.1:${address.port}/callback`);
    const client = { client_id: new URL('/hactl', callback).href };
    const url = new URL(ha.authorization_endpoint);
    url.search = new URLSearchParams({
      ...client,
      redirect_uri: callback.href,
      response_type: 'code',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256'
    }).toString();
    const pending = Promise.withResolvers<URLSearchParams>();
    let used = false;
    server.on('request', (req, res) => {
      const target = URL.parse(req.url ?? '', callback.origin);
      const query = target?.searchParams;
      if (
        used ||
        req.method !== 'GET' ||
        req.headers.host !== callback.host ||
        target?.origin !== callback.origin ||
        target.pathname !== callback.pathname ||
        !query ||
        query.get('state') !== state ||
        [...query.keys()].length !== new Set(query.keys()).size ||
        Boolean(query.get('code')) === query.has('error')
      ) {
        res.writeHead(400).end();
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      used = true;
      try {
        const parameters = oauth.validateAuthResponse(ha, client, target, state);
        deps.scrubToken(new Secret(parameters.get('code') ?? ''));
        res.end('Authorization received. Return to the terminal to confirm login.');
        pending.resolve(parameters);
      } catch {
        res.writeHead(400).end('Authorization failed. Return to the terminal.');
        pending.reject(new UnauthorizedError(`authorization denied for "${context.name}"`));
      }
    });
    const stop = deps.onInterrupt(() => pending.reject(new UnauthorizedError('login cancelled')));
    const timer = setTimeout(
      () => pending.reject(new TimeoutError('browser login timed out', 'Run context login again.')),
      waitMs
    );
    try {
      void deps.openBrowser(url.href).catch(() => pending.reject(unavailable));
      const parameters = await pending.promise;
      return grant(context, deps.fetch, {
        type: 'code',
        clientId: client.client_id,
        parameters,
        redirect: callback.href,
        verifier
      });
    } finally {
      clearTimeout(timer);
      stop();
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
