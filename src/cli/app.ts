import { Command, CommanderError, type CommandUnknownOpts } from '@commander-js/extra-typings';
import pkg from '../../package.json' with { type: 'json' };
import { registerApply } from '../commands/apply.ts';
import { registerCall } from '../commands/call.ts';
import { registerCheck } from '../commands/check.ts';
import { registerContextDelete } from '../commands/ctx/delete.ts';
import { registerContext } from '../commands/ctx/index.ts';
import { registerContextList } from '../commands/ctx/list.ts';
import { registerContextSet } from '../commands/ctx/set.ts';
import { registerContextTokenSet } from '../commands/ctx/token-set.ts';
import { registerContextUse } from '../commands/ctx/use.ts';
import { registerContextVerify } from '../commands/ctx/verify.ts';
import { registerDelete } from '../commands/delete.ts';
import { registerFlow } from '../commands/flow.ts';
import { registerGet } from '../commands/get.ts';
import { registerHistory } from '../commands/history.ts';
import { registerInit } from '../commands/init.ts';
import { registerLogbook } from '../commands/logbook.ts';
import { registerLogs } from '../commands/logs.ts';
import { registerOverview } from '../commands/overview.ts';
import { registerRelated } from '../commands/related.ts';
import { registerRestart } from '../commands/restart.ts';
import { registerSearch } from '../commands/search.ts';
import { registerSync } from '../commands/sync.ts';
import { registerTemplate } from '../commands/template.ts';
import { registerTraces } from '../commands/traces.ts';
import { registerUpgrade } from '../commands/upgrade.ts';
import { registerWatch } from '../commands/watch.ts';
import { HactlError, UsageError } from '../core/errors.ts';
import { errorMessage, wrapText } from '../core/util.ts';
import type { HactlContext } from './context.ts';
import { formatError, errorMeanings } from './diagnostics.ts';

const intro = `Connect Home Assistant OS (create a long-lived token in your HA profile first)
  hactl ctx set home --url https://ha.example.com --install haos
  hactl ctx token-set home
  hactl ctx use home
  hactl ctx verify
For containers, SSH and profile selection see hactl ctx --help.

Explore (read only)
  overview    Instance health and counts     search    Find IDs
  get         List or inspect resources      related   Follow links between IDs
  sync status Compare workspace with HA      flow available  List handlers

Troubleshoot (read only)
  history     Recorded states                logbook   Activity by time
  traces      Automation and script runs     watch     Live events
  logs        System and app logs            check     Validate YAML
  template    Render Jinja

Change Home Assistant
  call        Run a service                  restart   Restart and wait
  apply       Create or replace one item     delete    Remove one live item
  sync push   Apply workspace changes        init      Enable YAML packages
  flow        Follow HA forms and menus (stateful except available)
  Preview with --dry-run except for restart and flow (may create immediately).

Manage locally
  ctx         Connection profiles            sync pull Export to a workspace
  sync forget Stop managing an item
  upgrade     Replace the standalone binary

Use hactl <command> --help for examples. Use -- to end option parsing.
Switches take no value. Repeat only options marked repeatable.

Output and errors
  JSON except logs and template strings (text), watch (NDJSON) and
  get packages --source (YAML). Only the active token is redacted.
  Failures leave stdout empty except lines already streamed by watch or logs
  --follow. Stderr starts with a code and message, then an optional hint.
  Exit: 0 success, 251 unknown command, 252 invalid input, 1 other failure.

Headless use
  Set HACTL_CONTEXT to a saved profile. A non-empty HACTL_TOKEN overrides
  its keychain token. See hactl ctx --help for selection rules.`;
function guardOptions(command: CommandUnknownOpts) {
  for (const option of command.options) {
    let seen = false;
    command.on(`option:${option.name()}`, (value: unknown) => {
      // Commander can consume --dry-run or --help as the preceding option's value.
      if (
        typeof value === 'string' &&
        ['--dry-run', '--help', '--help-all', '--version', '-h', '-H', '-v'].includes(value)
      )
        throw new UsageError(`${option.long} needs a value before ${value}`);
      if (seen && !Array.isArray(command.getOptionValue(option.attributeName())))
        throw new UsageError(`Repeated option ${option.long}`);
      seen = true;
    });
  }
  command.commands.forEach(guardOptions);
}

export function app(ctx: HactlContext) {
  const root = new Command('hactl')
    .version(pkg.version, '-v, --version')
    .exitOverride()
    .helpCommand(false)
    .configureOutput({ writeOut: (s) => ctx.process.stdout.write(s), writeErr: () => {} })
    .configureHelp({ helpWidth: 80 });
  const profiles = registerContext(root);
  registerContextList(profiles, ctx);
  registerContextUse(profiles, ctx);
  registerContextSet(profiles, ctx);
  registerContextDelete(profiles, ctx);
  registerContextTokenSet(profiles, ctx);
  registerContextVerify(profiles, ctx);
  registerCall(root, ctx);
  registerFlow(root, ctx);
  registerRestart(root, ctx);
  registerOverview(root, ctx);
  registerSearch(root, ctx);
  registerRelated(root, ctx);
  registerTraces(root, ctx);
  registerLogbook(root, ctx);
  registerHistory(root, ctx);
  registerWatch(root, ctx);
  registerTemplate(root, ctx);
  registerLogs(root, ctx);
  registerCheck(root, ctx);
  registerUpgrade(root, ctx);
  registerGet(root, ctx);
  registerInit(root, ctx);
  registerApply(root, ctx);
  registerDelete(root, ctx);
  registerSync(root, ctx);
  guardOptions(root);
  root.configureHelp({
    formatHelp: () =>
      'hactl <command> [options] - Manage Home Assistant instances\n\n' +
      intro +
      '\n\nFor error codes and their meanings: hactl --help-all\n-h, --help    -v, --version\n'
  });
  return root;
}

export async function run(args: readonly string[], ctx: HactlContext, root = app(ctx)) {
  const out = ctx.process;
  try {
    if (!args.length || args[0] === '--help-all' || args[0] === '-H') {
      root.outputHelp();
      if (args.length)
        out.stdout.write(
          '\nError codes\n' +
            Object.entries(errorMeanings)
              .map(([k, v]) => wrapText(k + ' ' + v))
              .join('\n') +
            '\n'
        );
      return 0;
    }
    const group =
      args.length === 1 &&
      root.commands.find(
        (c) =>
          c.name() === args[0] && c.commands.length && c.name() !== 'apply' && c.name() !== 'delete'
      );
    if (group) {
      group.outputHelp();
      return 0;
    }
    await root.parseAsync([...args], { from: 'user' });
    return 0;
  } catch (e) {
    if (e instanceof CommanderError) {
      if (!e.exitCode) return 0;
      out.stderr.write(
        'usage_error: ' +
          e.message.replace(/^error: /, '') +
          '\nhint: Add `--help` to see the usage.\n'
      );
      return e.code === 'commander.unknownCommand' ? 251 : 252;
    }
    const diagnostic =
      e instanceof HactlError
        ? formatError(e)
        : `internal_error: ${errorMessage(e)}\nhint: Report it at https://github.com/houfio/hactl/issues.`;
    out.stderr.write(`${diagnostic}\n`);
    return e instanceof UsageError ? 252 : 1;
  }
}
