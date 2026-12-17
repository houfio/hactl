import { type Command, Option } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { parseContextName } from '../../local/contexts.ts';
import { setContext, type SetFlags } from '../../operations/profiles.ts';

export function addContextSetCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('set')
    .summary('Create or update a context')
    .configureHelp(
      page({
        notice: `Saves a local profile without selecting it or testing the connection.`,
        examples: [
          `hactl context set home --url https://ha.example.com --install haos`,
          `hactl context set lab --url http://ha:8123 --install docker --container ha`
        ],
        details: `Creating requires --url and --install: haos for Home Assistant OS, docker for Home
Assistant Container. A docker context needs --container unless one is saved. Updating
keeps values you do not supply, except switching to haos drops the container name.


Context names start with a lowercase letter or digit and can also contain dashes.
--url must be an HTTP or HTTPS base URL, optionally with a path, but without
credentials, a query or a fragment. --no-ssh removes the SSH target and cannot be
combined with --ssh.

Returns the saved profile as JSON (see hactl context list --help). A missing token adds a hint on stderr. For the first example, run hactl context token-set home, hactl context use home, then hactl context verify. For headless use see hactl context --help.`
      })
    )
    .argument('<name>', 'Context name', parseContextName)
    .option('--url <url>', 'Home Assistant base URL')
    .addOption(
      new Option('--install <install>', 'Install type').choices(['haos', 'docker'] as const)
    )
    .option('--container <name>', 'Container name for docker, required if none is saved')
    .option(
      '--ssh <target>',
      'SSH target for packages, components and verification, e.g. operator@ha.example.com'
    )
    // Keep removal separate from --ssh so either ordering of conflicting flags is rejected.
    .addOption(Object.assign(new Option('--no-ssh', 'Remove the SSH target'), { negate: false }))
    .action(async (name, flags) => {
      const entry = await setContext(ctx, flags as SetFlags, name);
      printJson(ctx, entry);
      if (entry.token === 'missing') {
        ctx.process.stderr.write(`hint: Store a token with \`hactl context token-set ${name}\`.\n`);
      }
    });
}
