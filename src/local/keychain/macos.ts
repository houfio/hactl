import { UsageError } from '../../core/errors.ts';
import { runTool } from '../../ha/run.ts';
import { Secret } from '../secret.ts';
import type { Keychain } from './index.ts';
import { toolFailed } from './run.ts';

/** `security` exits with 44 when the item does not exist. */
const itemNotFound = 44;

/** HA long-lived tokens are JWTs; anything else would need quoting inside `security -i`. */
const tokenPattern = /^[A-Za-z0-9._-]+$/;

export function macosKeychain(
  path: string,
  env: Readonly<Record<string, string | undefined>>
): Keychain {
  const find = async (context: string, mode: 'read' | 'check') => {
    const result = await runTool(
      path,
      ['find-generic-password', '-s', 'hactl', '-a', context, ...(mode === 'read' ? ['-w'] : [])],
      env
    );
    if (result.code === itemNotFound) {
      return undefined;
    }
    if (result.code !== 0) {
      throw toolFailed(
        'security',
        mode === 'read' ? 'read the token' : 'look up the token',
        result
      );
    }
    return result;
  };

  return {
    async get(context) {
      const result = await find(context, 'read');
      return result === undefined
        ? undefined
        : new Secret(result.stdout.toString('utf8').replace(/\r?\n$/, ''));
    },

    async has(context) {
      return (await find(context, 'check')) !== undefined;
    },

    async set(context, token) {
      const value = token.reveal();
      if (!tokenPattern.test(value)) {
        throw new UsageError(
          'the token contains characters a Home Assistant token never has',
          'Paste only the long-lived access token from your Home Assistant profile.'
        );
      }
      // `security -i` reads commands from stdin, so the token never appears in an argument list.
      const command = `add-generic-password -U -s hactl -a ${context} -w ${value}\n`;
      const result = await runTool(path, ['-i'], env, command);
      if (result.code !== 0 || result.stderr.trim() !== '') {
        throw toolFailed('security', 'store the token', result);
      }
    },

    async delete(context) {
      const result = await runTool(
        path,
        ['delete-generic-password', '-s', 'hactl', '-a', context],
        env
      );
      if (result.code !== 0 && result.code !== itemNotFound) {
        throw toolFailed('security', 'delete the token', result);
      }
    }
  };
}
