import { KeychainUnavailableError } from '../../core/errors.ts';
import { findOnPath } from '../../ha/run.ts';
import type { Secret } from '../secret.ts';
import { linuxKeychain } from './linux.ts';
import { macosKeychain } from './macos.ts';

/** One token per context, stored under service `hactl` with the context name as account. */
export interface Keychain {
  readonly get: (context: string) => Promise<Secret | undefined>;
  readonly has: (context: string) => Promise<boolean>;
  readonly set: (context: string, token: Secret) => Promise<void>;
  readonly delete: (context: string) => Promise<void>;
}

/** No keychain at all on this machine (unsupported platform or tool missing), as opposed to a failing keychain. */
export class NoKeychainError extends KeychainUnavailableError {}

const environmentAuthHint = 'Set HACTL_CONTEXT and HACTL_TOKEN to authenticate without a keychain.';

export function createKeychain(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>
): Keychain {
  const backend = (() => {
    switch (platform) {
      case 'darwin':
        return { tool: 'security', build: macosKeychain };
      case 'linux':
        return { tool: 'secret-tool', build: linuxKeychain };
      default:
        return undefined;
    }
  })();

  const resolve = async (): Promise<Keychain> => {
    if (backend === undefined) {
      throw new NoKeychainError(
        `storing tokens is not supported on ${platform}`,
        environmentAuthHint
      );
    }
    const path = await findOnPath(backend.tool, env);
    if (path === undefined) {
      throw new NoKeychainError(
        `\`${backend.tool}\` was not found on PATH`,
        backend.tool === 'secret-tool'
          ? 'Install `libsecret-tools` to use the keychain, or set HACTL_CONTEXT and HACTL_TOKEN to authenticate without it.'
          : environmentAuthHint
      );
    }
    return backend.build(path, env);
  };

  return {
    get: async (context) => (await resolve()).get(context),
    has: async (context) => (await resolve()).has(context),
    set: async (context, token) => (await resolve()).set(context, token),
    delete: async (context) => (await resolve()).delete(context)
  };
}
