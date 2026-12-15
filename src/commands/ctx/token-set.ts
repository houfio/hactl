import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../cli/context.ts';
import { printJson } from '../../cli/context.ts';
import { contextNameParameter } from '../../cli/flags.ts';
import { page } from '../../cli/page.ts';
import { UsageError } from '../../core/errors.ts';
import { storeToken } from '../../operations/profiles.ts';

export const tokenSetCommand = buildCommand<{ readonly token?: string }, [string], HactlContext>({
  docs: {
    brief: "Store a context's token in the OS keychain",
    fullDescription: page({
      notice: `Stores a token locally. Never pass a token as a command argument.`,
      examples: [`hactl ctx token-set home`],
      details: `Create a long-lived access token in your Home Assistant profile, then give it to this
command on a terminal's hidden prompt or piped to standard input, never as a flag.
It reads stdin to EOF and drops one trailing line ending. Empty input and --token are
rejected. The token is stored for the named context without checking it against Home
Assistant.

Returns the profile and token status as JSON, never the token. HACTL_CONTEXT selects the profile; a non-empty HACTL_TOKEN overrides its saved token. To test the example, unset HACTL_TOKEN and run HACTL_CONTEXT=home hactl ctx verify.`
    })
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
    printJson(this, await storeToken(this, name));
  }
});
