import { type Command, Option } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { contextModes, parseContextName } from '../../local/contexts.ts';
import { setContext, type SetFlags } from '../../operations/profiles.ts';

export function addContextSetCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('set')
    .summary('Create or update a context')
    .configureHelp(
      page({
        notice: `Saves a local profile without connecting. On a fresh setup the first profile becomes the global choice.`,
        examples: [
          `hactl context set home --url https://ha.example.com --mode read-only`,
          `hactl context set home --mode read-write`,
          `hactl context set home --ssh user@host --install docker --container ha`
        ],
        details: `Creating requires --url and --mode. Use read-only for inspection and previews,
read-write to allow changes. Later profiles do not change selection. Project and
environment choices still take precedence. Updates preserve omitted fields.
Adding --ssh requires --install haos for Home Assistant OS or --install docker
and --container for Home Assistant Container. Switching to haos drops the container.

Context names start with a lowercase letter or digit and can also contain dashes.
--url must be an HTTP or HTTPS base URL, optionally with a path, but without
credentials, a query or a fragment. --no-ssh removes all SSH settings and cannot be
combined with --ssh, --install or --container.

Returns the saved profile as JSON (see hactl context list --help). When "auth" is "missing", stderr includes a login hint. Run hactl context login home, then hactl overview. To switch, run hactl context use home. Test with hactl context verify. For headless use see hactl context --help.`
      })
    )
    .argument('<name>', 'Context name', parseContextName)
    .option('--url <url>', 'Home Assistant base URL')
    .addOption(
      new Option('--mode <mode>', 'Access to Home Assistant (required on creation)').choices([
        ...contextModes
      ])
    )
    .addOption(
      new Option('--install <install>', 'Installation type for SSH').choices([
        'haos',
        'docker'
      ] as const)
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
      if (entry.auth === 'missing') {
        ctx.process.stderr.write(`hint: Sign in with \`hactl context login ${name}\`.\n`);
      }
    });
}
