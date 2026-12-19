import { Command, CommanderError, type CommandUnknownOpts } from '@commander-js/extra-typings';
import pkg from '../../package.json' with { type: 'json' };
import { addApplyCommand } from '../commands/apply.ts';
import { addCallCommand } from '../commands/call.ts';
import { addCheckCommand } from '../commands/check.ts';
import { addContextCommand } from '../commands/context/index.ts';
import { addDeleteCommand } from '../commands/delete.ts';
import { addFlowCommand } from '../commands/flow.ts';
import { addGetCommand } from '../commands/get.ts';
import { addHistoryCommand } from '../commands/history.ts';
import { addInitCommand } from '../commands/init.ts';
import { addLogbookCommand } from '../commands/logbook.ts';
import { addLogsCommand } from '../commands/logs.ts';
import { addOverviewCommand } from '../commands/overview.ts';
import { addRelatedCommand } from '../commands/related.ts';
import { addRestartCommand } from '../commands/restart.ts';
import { addSearchCommand } from '../commands/search.ts';
import { addSyncCommand } from '../commands/sync.ts';
import { addTemplateCommand } from '../commands/template.ts';
import { addTracesCommand } from '../commands/traces.ts';
import { addUpgradeCommand } from '../commands/upgrade.ts';
import { addWatchCommand } from '../commands/watch.ts';
import { HactlError, UsageError } from '../core/errors.ts';
import { errorMessage, wrapText } from '../core/util.ts';
import type { HactlContext } from './context.ts';
import { formatError, errorMeanings } from './diagnostics.ts';
import { workflow } from './page.ts';

function rootHelp(root: CommandUnknownOpts) {
  const groups = new Map<string, string[]>();
  function index(command: CommandUnknownOpts, prefix = '') {
    const name = prefix + command.name();
    const group = command.helpGroup();
    if (group) {
      const entries = groups.get(group) ?? [];
      entries.push(`  ${name.padEnd(15)} ${command.summary()}`);
      groups.set(group, entries);
    }
    for (const child of command.commands) if (child.helpGroup()) index(child, `${name} `);
  }
  root.commands.forEach((command) => index(command));
  const navigation = Object.values(workflow).map((group) =>
    [group, ...(groups.get(group) ?? [])].join('\n')
  );
  return `hactl <command> [options] - Explore Home Assistant and manage configuration

First connection (sign in through your browser)
  hactl context set home --url https://ha.example.com --mode read-only
  hactl context login home
  hactl overview
The first profile becomes the global choice. Test with hactl context verify.
For manual login use hactl context login home --token. See hactl context --help.
Login and logout manage HA sessions; context delete removes only local data.

${navigation.join('\n\n')}

Read-only profiles allow reads, local edits and supported --dry-run previews.
They block all live calls (even data-only services) and stateful flows.
Check hactl context list before writing. Preview with --dry-run except for
restart and stateful flows (which may create immediately). Export first:
apply and sync push replace managed settings; omitted fields reset.

Use hactl <command> --help for examples. Use -- to end option parsing.
Switches take no value. Repeat only options marked repeatable.

Output and errors
  JSON except logs and template strings (text), watch (NDJSON) and
  get package --source (YAML). Loaded credentials are redacted.
  Failures leave stdout empty except lines already streamed by watch or logs
  --follow. Stderr starts with a code and message, then an optional hint.
  Exit: 0 success, 251 unknown command, 252 invalid input, 1 other failure.

Headless use
  Set HACTL_CONTEXT to a saved profile. A non-empty HACTL_TOKEN overrides
  its keychain token. See hactl context --help for selection rules.

--help    --version    --errors (error codes and recovery)
`;
}
function guardOptions(command: CommandUnknownOpts) {
  command.helpCommand(false);
  for (const option of command.options) {
    let seen = false;
    command.on(`option:${option.name()}`, (value: unknown) => {
      // Commander can consume --dry-run or --help as the preceding option's value.
      if (
        typeof value === 'string' &&
        ['--dry-run', '--help', '--errors', '--help-all', '--version', '-h', '-H', '-v'].includes(
          value
        )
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
    .version(pkg.version, '--version')
    .helpOption('--help')
    .exitOverride()
    .configureOutput({ writeOut: (s) => ctx.process.stdout.write(s), writeErr: () => {} })
    .configureHelp({ helpWidth: 80 });
  root.commandsGroup(workflow.local);
  addContextCommand(root, ctx);
  addUpgradeCommand(root, ctx);
  root.commandsGroup(workflow.explore);
  addOverviewCommand(root, ctx);
  addGetCommand(root, ctx);
  addSearchCommand(root, ctx);
  addRelatedCommand(root, ctx);
  root.commandsGroup(workflow.investigate);
  addHistoryCommand(root, ctx);
  addTracesCommand(root, ctx);
  addLogbookCommand(root, ctx);
  addWatchCommand(root, ctx);
  addTemplateCommand(root, ctx);
  addLogsCommand(root, ctx);
  addCheckCommand(root, ctx);
  root.commandsGroup(workflow.write);
  addApplyCommand(root, ctx);
  addDeleteCommand(root, ctx);
  addCallCommand(root, ctx);
  addFlowCommand(root, ctx);
  addInitCommand(root, ctx);
  addRestartCommand(root, ctx);
  root.commandsGroup('');
  addSyncCommand(root, ctx);
  guardOptions(root);
  root.configureHelp({ formatHelp: rootHelp });
  return root;
}

export async function run(args: readonly string[], ctx: HactlContext, root = app(ctx)) {
  const out = ctx.process;
  let path = root.name();
  function track(command: CommandUnknownOpts) {
    if (!command.commands.length) return;
    command.hook('preSubcommand', (_, child) => {
      path += ` ${child.name()}`;
    });
    command.commands.forEach(track);
  }
  track(root);
  try {
    if (!args.length) {
      root.outputHelp();
      return 0;
    }
    if (args.length === 1 && args[0] === '--errors') {
      const entries = Object.entries(errorMeanings).map(
        ([code, meaning]) => `${code}\n  ${wrapText(meaning).replaceAll('\n', '\n  ')}`
      );
      out.stdout.write(`Error codes\n\n${entries.join('\n\n')}\n`);
      return 0;
    }
    // Reject mixed lookups before Commander can exit early on help or version.
    const end = args.indexOf('--');
    const options = end < 0 ? args : args.slice(0, end);
    if (
      args[0] === 'context' &&
      args[1] === 'login' &&
      options.some((arg) => arg === '--token' || arg.startsWith('--token='))
    ) {
      // Commander includes unexpected positional values in diagnostics.
      if (
        options.some((arg) => arg.startsWith('--token=')) ||
        args.slice(2).filter((arg) => arg !== '--token' && arg !== '--help' && arg !== '--')
          .length > 1
      ) {
        throw new UsageError(
          '--token takes no value',
          'Paste at the hidden prompt or pipe to standard input.'
        );
      }
    }
    for (const arg of options) {
      if (arg === '--help-all' || arg === '-H' || arg === '--errors')
        throw new UsageError(`Invalid option ${arg} here`, 'Use hactl --errors on its own.');
      if (arg === '-v') throw new UsageError('Unknown option -v', 'Use hactl --version.');
      if (arg === '-h' && (options.includes('--version') || options.includes('--help')))
        throw new UsageError('Unknown option -h', 'Use hactl --help.');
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
        'usage_error: ' + e.message.replace(/^error: /, '') + `\nhint: See ${path} --help.\n`
      );
      return e.code === 'commander.unknownCommand' ? 251 : 252;
    }
    const diagnostic =
      e instanceof HactlError
        ? formatError(e)
        : `internal_error: ${errorMessage(e)}\nhint: Report it at https://github.com/houfio/hactl/issues.`;
    const fallback = e instanceof UsageError && !e.hint ? `\nhint: See ${path} --help.` : '';
    out.stderr.write(`${diagnostic}${fallback}\n`);
    return e instanceof UsageError ? 252 : 1;
  }
}
