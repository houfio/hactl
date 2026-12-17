import { type Command, Option } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { UsageError } from '../../core/errors.ts';
import { parseContextName } from '../../local/contexts.ts';
import { storeToken } from '../../operations/profiles.ts';

export function addContextTokenSetCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('token-set')
    .summary("Store a context's token in the OS keychain")
    .configureHelp(
      page({
        notice: `Stores a token locally. Never pass a token as a command argument.`,
        examples: [`hactl context token-set home`],
        details: `Create a long-lived access token in your Home Assistant profile, then give it to this
command on a terminal's hidden prompt or piped to standard input, never as a flag.
It reads stdin to EOF and drops one trailing line ending. Empty input and --token are
rejected. The token is stored for the named context without checking it against Home
Assistant.

Returns the profile and token status as JSON, never the token. HACTL_CONTEXT selects the profile; a non-empty HACTL_TOKEN overrides its saved token. To test the example, unset HACTL_TOKEN and run HACTL_CONTEXT=home hactl context verify.`
      })
    )
    .argument('<name>', 'Context name', parseContextName)
    .addOption(new Option('--token <token>', 'Not supported').hideHelp())
    .action(async (name, flags) => {
      if (flags.token !== undefined) {
        throw new UsageError(
          'the token cannot be passed as a flag',
          'Paste it at the prompt or pipe it to standard input.'
        );
      }
      printJson(ctx, await storeToken(ctx, name));
    });
}
