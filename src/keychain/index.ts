import { KeychainUnavailableError } from '../errors.ts';
import type { Secret } from '../secret.ts';
import { linuxKeychain } from './linux.ts';
import { macosKeychain } from './macos.ts';
import { findOnPath } from './run.ts';

/** One token per context, stored under service `hactl` with the context name as account. */
export interface Keychain {
  readonly get: (context: string) => Promise<Secret | undefined>;
  readonly set: (context: string, token: Secret) => Promise<void>;
  readonly delete: (context: string) => Promise<void>;
}

export const keychainService = 'hactl';

/** No keychain at all on this machine (unsupported platform or tool missing), as opposed to a failing keychain. */
export class NoKeychainError extends KeychainUnavailableError {}

/** Picks the backend by platform; the system tool is looked up on `PATH` when first used. */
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
        'hactl stores tokens in the macOS keychain or the Linux Secret Service; run it on macOS or Linux.'
      );
    }
    const path = await findOnPath(backend.tool, env);
    if (path === undefined) {
      throw new NoKeychainError(
        `\`${backend.tool}\` was not found on PATH`,
        backend.tool === 'secret-tool'
          ? "Install libsecret's `secret-tool` (for example the `libsecret-tools` package) and make sure a Secret Service is running."
          : '`security` ships with macOS in /usr/bin; make sure /usr/bin is on PATH.'
      );
    }
    return backend.build(path, env);
  };

  return {
    get: async (context) => (await resolve()).get(context),
    set: async (context, token) => (await resolve()).set(context, token),
    delete: async (context) => (await resolve()).delete(context)
  };
}
