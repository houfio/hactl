import { ConflictError, KeychainUnavailableError } from '../core/errors.ts';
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
import { readAccount, saveCredential, manualToken, type Credential } from '../local/credential.ts';
import { loadEntry } from '../local/entry.ts';
import { withAccount } from '../local/guard.ts';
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
  const snapshot = await readAccount(deps, name);
  const candidate = manual
    ? manualToken((await deps.readToken()).replace(/\r?\n$/, ''))
    : await browserLogin(profile, deps);
  deps.scrubToken(candidate.token);
  const active: ActiveContext = {
    context: profile,
    token: candidate.token,
    source: candidate.type
  };
  let current;
  let unused: Credential | undefined = candidate;
  try {
    await getConfig(deps.fetch, active);
    (await openHa(deps.connect, active)).close();
    current = await withAccount(deps.homedir, name, async () => {
      const updated = requireContext(await loadContexts(folder), name);
      if (
        baseUrl(updated) !== baseUrl(profile) ||
        (await deps.keychain.get(name))?.reveal() !== snapshot?.raw.reveal()
      ) {
        throw new ConflictError(
          `profile or credential changed during login for "${name}"`,
          'Check context list and retry login.'
        );
      }
      await saveCredential(deps, name, candidate);
      // A lock release error after committing must not revoke the new session.
      unused = snapshot?.credential;
      return updated;
    });
  } finally {
    await cleanup(deps, profile, unused);
  }
  if (snapshot?.error)
    deps.process.stderr.write(
      'hint: Replaced an invalid credential. Check for stale sessions in Home Assistant.\n'
    );
  return loadEntry(deps, current, selection, candidate.type);
}

export async function logout(deps: LoginEnv, name: string) {
  const selection = await loadSelection(deps);
  return withAccount(deps.homedir, name, async () => {
    const profile = requireContext(await loadContexts(configFolder(deps.env, deps.homedir)), name);
    const account = await readAccount(deps, name);
    if (account?.error) throw account.error;
    if (account) {
      const credential = account.credential;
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
    return loadEntry(deps, profile, selection, 'missing');
  });
}
