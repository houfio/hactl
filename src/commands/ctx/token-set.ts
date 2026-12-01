import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, requireContext } from '../../contexts.ts';
import { loadEntry } from '../../entry.ts';
import { UsageError } from '../../errors.ts';
import { configFolder } from '../../paths.ts';
import { Secret } from '../../secret.ts';
import { contextNameParameter } from '../flags.ts';

export const tokenSetCommand = buildCommand<{ readonly token?: string }, [string], HactlContext>({
  docs: {
    brief: "Store a context's token in the OS keychain, read from a hidden prompt or standard input"
  },
  parameters: {
    flags: {
      // Hidden and always rejected, so `--token` gets a targeted message instead of a generic one.
      token: { kind: 'parsed', parse: String, optional: true, hidden: true, brief: 'Not supported' }
    },
    positional: {
      kind: 'tuple',
      parameters: [contextNameParameter]
    }
  },
  async func(flags, name) {
    if (flags.token !== undefined) {
      throw new UsageError(
        'the token cannot be passed as a flag',
        `The token is read from standard input or a hidden prompt: run \`hactl ctx token-set ${name}\` and paste it.`
      );
    }
    const definition = requireContext(
      await loadContexts(configFolder(this.env, this.homedir)),
      name
    );

    const token = (await this.readToken()).replace(/\r?\n$/, '');
    if (token === '') {
      throw new UsageError(
        'no token was given',
        `Run \`hactl ctx token-set ${name}\` and paste the token.`
      );
    }
    await this.keychain.set(name, new Secret(token));
    printJson(this, await loadEntry(this, definition));
  }
});
