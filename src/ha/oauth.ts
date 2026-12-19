import * as oauth from 'oauth4webapi';
import { HaError, UnauthorizedError, UnreachableError } from '../core/errors.ts';
import { baseUrl, type ContextDefinition } from '../local/contexts.ts';
import { checkDestination, type Session } from '../local/credential.ts';
import { Secret } from '../local/secret.ts';

// HA discovery can advertise an internal container port behind a proxy.
export function endpoints(context: ContextDefinition) {
  const issuer = baseUrl(context);
  return {
    issuer,
    authorization_endpoint: `${issuer}/auth/authorize`,
    token_endpoint: `${issuer}/auth/token`,
    revocation_endpoint: `${issuer}/auth/revoke`
  };
}

function requestOptions(url: string, send: typeof fetch): oauth.TokenEndpointRequestOptions {
  return {
    [oauth.allowInsecureRequests]: url.startsWith('http:'),
    signal: AbortSignal.timeout(10_000),
    [oauth.customFetch]: async (input, options) => {
      try {
        return await send(input, { ...options, redirect: 'error' });
      } catch {
        throw new UnreachableError(
          `authentication request failed at ${url}`,
          'Check the connection and use the final URL without redirects.'
        );
      }
    }
  };
}

export async function grant(
  context: ContextDefinition,
  send: typeof fetch,
  request:
    | {
        type: 'code';
        clientId: string;
        parameters: URLSearchParams;
        redirect: string;
        verifier: string;
      }
    | Session
): Promise<Session> {
  if (request.type === 'oauth') checkDestination(request, context);
  const ha = endpoints(context);
  const client = { client_id: request.clientId };
  const options = requestOptions(ha.issuer, send);
  const start = Date.now();
  try {
    const result =
      request.type === 'code'
        ? await oauth.processAuthorizationCodeResponse(
            ha,
            client,
            await oauth.authorizationCodeGrantRequest(
              ha,
              client,
              oauth.None(),
              request.parameters,
              request.redirect,
              request.verifier,
              options
            )
          )
        : await oauth.processRefreshTokenResponse(
            ha,
            client,
            await oauth.refreshTokenGrantRequest(
              ha,
              client,
              oauth.None(),
              request.refresh.reveal(),
              options
            )
          );
    const refresh = result.refresh_token
      ? new Secret(result.refresh_token)
      : request.type === 'oauth'
        ? request.refresh
        : undefined;
    if (
      !refresh ||
      !result.expires_in ||
      result.token_type !== 'bearer' ||
      !Number.isSafeInteger(start + result.expires_in * 1000)
    )
      throw new Error();
    return {
      type: 'oauth',
      url: ha.issuer,
      clientId: request.clientId,
      token: new Secret(result.access_token, [refresh]),
      refresh,
      expiresAt: start + result.expires_in * 1000
    };
  } catch (error) {
    if (error instanceof UnreachableError) throw error;
    if (error instanceof oauth.ResponseBodyError && error.error === 'invalid_grant') {
      throw new UnauthorizedError(
        `login expired or rejected for context "${context.name}"`,
        `Run \`hactl context login ${context.name}\` to sign in again.`
      );
    }
    throw new HaError(
      `OAuth token exchange failed for "${context.name}"`,
      `Check the HA URL and OAuth support, or use \`hactl context login ${context.name} --token\`.`
    );
  }
}

export async function revoke(context: ContextDefinition, send: typeof fetch, session: Session) {
  checkDestination(session, context);
  try {
    const response = await oauth.revocationRequest(
      endpoints(context),
      { client_id: session.clientId },
      oauth.None(),
      session.refresh.reveal(),
      requestOptions(session.url, send)
    );
    await oauth.processRevocationResponse(response);
  } catch (error) {
    const Failure = error instanceof UnreachableError ? UnreachableError : HaError;
    throw new Failure(
      `could not confirm logout for "${context.name}"`,
      'Retry logout or revoke the session in your Home Assistant profile.'
    );
  }
}
