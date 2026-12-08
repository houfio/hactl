import { runTool } from '../run.ts';
import { Secret } from '../secret.ts';
import type { Keychain } from './index.ts';
import { toolFailed } from './run.ts';

const attributes = (context: string): readonly string[] => ['service', 'hactl', 'context', context];

export function linuxKeychain(
  path: string,
  env: Readonly<Record<string, string | undefined>>
): Keychain {
  const get = async (context: string): Promise<Secret | undefined> => {
    const result = await runTool(path, ['lookup', ...attributes(context)], env);
    // `secret-tool lookup` exits 1 with no output when nothing matches.
    if (result.code !== 0) {
      if (result.stdout.length === 0 && result.stderr.trim() === '') {
        return undefined;
      }
      throw toolFailed('secret-tool', 'read the token', result);
    }
    const value = result.stdout.toString('utf8').replace(/\r?\n$/, '');
    return value === '' ? undefined : new Secret(value);
  };

  return {
    get,

    // `secret-tool` has no existence-only query; the value is read but never kept.
    async has(context) {
      return (await get(context)) !== undefined;
    },

    async set(context, token) {
      const result = await runTool(
        path,
        ['store', '--label', `hactl ${context}`, ...attributes(context)],
        env,
        token.reveal()
      );
      if (result.code !== 0) {
        throw toolFailed('secret-tool', 'store the token', result, token);
      }
    },

    async delete(context) {
      const result = await runTool(path, ['clear', ...attributes(context)], env);
      if (result.code !== 0 && result.stderr.trim() !== '') {
        throw toolFailed('secret-tool', 'delete the token', result);
      }
    }
  };
}
