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
  return `hactl <command> [options] - Manage Home Assistant instances

Connect Home Assistant OS (create a long-lived token in your HA profile first)
  hactl ctx set home --url https://ha.example.com --install haos
  hactl ctx token-set home
  hactl ctx use home
  hactl ctx verify
For containers, SSH and profile selection see hactl ctx --help.

${navigation.join('\n\n')}

Before writing, check hactl ctx list. Preview HA changes with --dry-run except
for restart and stateful flows (which may create immediately). Export first:
apply and sync push replace managed settings; omitted fields reset.

Use hactl <command> --help for examples. Use -- to end option parsing.
Switches take no value. Repeat only options marked repeatable.

Output and errors
  JSON except logs and template strings (text), watch (NDJSON) and
  get package --source (YAML). Only the active token is redacted.
  Failures leave stdout empty except lines already streamed by watch or logs
  --follow. Stderr starts with a code and message, then an optional hint.
  Exit: 0 success, 251 unknown command, 252 invalid input, 1 other failure.

Headless use
  Set HACTL_CONTEXT to a saved profile. A non-empty HACTL_TOKEN overrides
  its keychain token. See hactl ctx --help for selection rules.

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
  const profiles = registerContext(root);
  registerContextList(profiles, ctx);
  registerContextUse(profiles, ctx);
  registerContextSet(profiles, ctx);
  registerContextDelete(profiles, ctx);
  registerContextTokenSet(profiles, ctx);
  registerContextVerify(profiles, ctx);
  registerUpgrade(root, ctx);
  root.commandsGroup(workflow.explore);
  registerOverview(root, ctx);
  registerGet(root, ctx);
  registerSearch(root, ctx);
  registerRelated(root, ctx);
  root.commandsGroup(workflow.investigate);
  registerHistory(root, ctx);
  registerTraces(root, ctx);
  registerLogbook(root, ctx);
  registerWatch(root, ctx);
  registerTemplate(root, ctx);
  registerLogs(root, ctx);
  registerCheck(root, ctx);
  root.commandsGroup(workflow.write);
  registerApply(root, ctx);
  registerDelete(root, ctx);
  registerCall(root, ctx);
  registerFlow(root, ctx);
  registerInit(root, ctx);
  registerRestart(root, ctx);
  root.commandsGroup('');
  registerSync(root, ctx);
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
