import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, requireContext } from '../../contexts.ts';
import { contextEntry, tokenState } from '../../entry.ts';
import { UsageError } from '../../errors.ts';
import { configFolder } from '../../paths.ts';
import { Secret } from '../../secret.ts';
import { loadSelection } from '../../settings.ts';
import { contextNameParameter } from '../flags.ts';

export const tokenSetCommand = buildCommand<{ readonly token?: string }, [string], HactlContext>({
  docs: {
    brief:
      "Store a context's token in the OS keychain, read from a hidden prompt or standard input",
    fullDescription: `Store a context's token in the OS keychain, read from a hidden prompt or standard input

Create a long-lived access token in your Home Assistant profile. This replaces the token
for an existing context without checking it against Home Assistant.
On a terminal it reads from a hidden prompt on standard error; otherwise it reads
standard input to EOF and removes one trailing line ending. Empty input and the
--token flag are rejected.

Prints the context as JSON with its token status and, if active, what selected it
(see \`hactl ctx list --help\`). Never prints the token. Use \`hactl ctx verify\` to test
the token after selecting the context. If HACTL_TOKEN applies, verification still uses
it instead of the token just stored. Unset HACTL_TOKEN to test the keychain token.
Replace home with an existing context name.

  hactl ctx token-set home`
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
        'Paste it at the prompt or pipe it to standard input.'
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
        'Paste it at the prompt or pipe it to standard input.'
      );
    }
    const selection = await loadSelection(this);
    await this.keychain.set(name, new Secret(token));
    printJson(
      this,
      contextEntry(definition, {
        selection,
        token: await tokenState(this.keychain, this.env, name)
      })
    );
  }
});
