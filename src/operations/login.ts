import { ConfigError, ConflictError, KeychainUnavailableError } from '../core/errors.ts';
import { getConfig, type ConnectionEnv } from '../ha/http.ts';
import { revoke } from '../ha/oauth.ts';
import { openHa } from '../ha/websocket.ts';
import type { ActiveContext } from '../local/active.ts';
import { browserLogin, type BrowserEnv } from '../local/browser.ts';
import {
  baseUrl,
  loadContexts,
  requireContext,
  type ContextDefinition
} from '../local/contexts.ts';
import {
  decodeCredential,
  encodeCredential,
  manualToken,
  type Credential
} from '../local/credential.ts';
import { contextEntry, tokenState } from '../local/entry.ts';
import { withAccount } from '../local/keychain/guard.ts';
import { configFolder } from '../local/paths.ts';
import { loadSelection } from '../local/settings.ts';

type LoginEnv = ConnectionEnv &
  BrowserEnv & {
    readonly readToken: () => Promise<string>;
    readonly process: { stderr: { write: (message: string) => void } };
  };

async function cleanup(
  deps: LoginEnv,
  profile: ContextDefinition,
  credential: Credential | undefined
) {
  if (credential?.type !== 'oauth') return;
  try {
    await revoke(profile, deps.fetch, credential);
  } catch {
    deps.process.stderr.write(
      `hint: Revoke the unused browser session for "${profile.name}" in its original HA profile.\n`
    );
  }
}

export async function login(deps: LoginEnv, name: string, manual: boolean) {
  const folder = configFolder(deps.env, deps.homedir);
  const profile = requireContext(await loadContexts(folder), name);
  const selection = await loadSelection(deps);
  const snapshot = await deps.keychain.get(name);
  let previous: Credential | undefined;
  if (snapshot) {
    deps.scrubToken(snapshot);
    try {
      previous = decodeCredential(snapshot);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      deps.process.stderr.write(
        'hint: Invalid credential record. Check for stale sessions in Home Assistant.\n'
      );
    }
  }
  const candidate = manual
    ? manualToken((await deps.readToken()).replace(/\r?\n$/, ''))
    : await browserLogin(profile, deps);
  const encoded = encodeCredential(candidate);
  deps.scrubToken(candidate.token);
  deps.scrubToken(encoded);
  const active: ActiveContext = {
    context: profile,
    token: candidate.token,
    source: candidate.type === 'oauth' ? 'oauth' : 'keychain'
  };
  let current;
  try {
    await getConfig(deps.fetch, active);
    (await openHa(deps.connect, active)).close();
    current = await withAccount(deps.homedir, name, async () => {
      const updated = requireContext(await loadContexts(folder), name);
      if (
        baseUrl(updated) !== baseUrl(profile) ||
        (await deps.keychain.get(name))?.reveal() !== snapshot?.reveal()
      ) {
        throw new ConflictError(
          `profile or credential changed during login for "${name}"`,
          'Check context list and retry login.'
        );
      }
      await deps.keychain.set(name, encoded);
      return updated;
    });
  } catch (error) {
    await cleanup(deps, profile, candidate);
    throw error;
  }
  await cleanup(deps, current, previous);
  return contextEntry(current, {
    selection,
    token: await tokenState(deps.keychain, deps.env, name)
  });
}

export async function logout(deps: LoginEnv, name: string) {
  const selection = await loadSelection(deps);
  return withAccount(deps.homedir, name, async () => {
    const profile = requireContext(await loadContexts(configFolder(deps.env, deps.homedir)), name);
    const raw = await deps.keychain.get(name);
    if (raw) {
      const credential = decodeCredential(raw);
      deps.scrubToken(credential.token);
      if (credential.type === 'oauth') await revoke(profile, deps.fetch, credential);
      try {
        await deps.keychain.delete(name);
      } catch (error) {
        if (credential.type === 'token') throw error;
        throw new KeychainUnavailableError(
          'HA revoked the session but local removal failed',
          'Unlock the keychain and retry logout.'
        );
      }
    }
    return contextEntry(profile, {
      selection,
      token: await tokenState(deps.keychain, deps.env, name)
    });
  });
}
