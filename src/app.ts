import {
  ArgumentParseError,
  buildApplication,
  buildRouteMap,
  ExitCode,
  text_en,
  type ApplicationText
} from '@stricli/core';
import pkg from '../package.json' with { type: 'json' };
import { callCommand } from './commands/call.ts';
import { checkCommand } from './commands/check.ts';
import { ctxRoutes } from './commands/ctx/index.ts';
import { diagnoseCommand } from './commands/diagnose.ts';
import { getRoutes } from './commands/get/index.ts';
import { logsCommand } from './commands/logs.ts';
import { overviewCommand } from './commands/overview.ts';
import { queryCommand } from './commands/query.ts';
import { relatedCommand } from './commands/related.ts';
import { searchCommand } from './commands/search.ts';
import { templateCommand } from './commands/template.ts';
import { upgradeCommand } from './commands/upgrade.ts';
import type { HactlContext } from './context.ts';
import { errorMeanings, HactlError, UsageError } from './errors.ts';

const usageHint = 'hint: Add `--help` to see the usage.';

function formatFailure(exc: unknown): string {
  if (exc instanceof HactlError) {
    return exc.format();
  }
  const message = exc instanceof Error ? exc.message : String(exc);
  return `internal_error: ${message}\nhint: Report it at https://github.com/houfio/hactl/issues.`;
}

/** Every failure starts with a stable code: hactl's own errors as is, stricli's parse errors as `usage_error`. */
const text: ApplicationText = {
  ...text_en,
  exceptionWhileParsingArguments(exc, ansiColor) {
    if (exc instanceof ArgumentParseError && exc.exception instanceof HactlError) {
      return exc.exception.format();
    }
    return `usage_error: ${text_en.exceptionWhileParsingArguments.call(this, exc, ansiColor)}\n${usageHint}`;
  },
  noCommandRegisteredForInput(args) {
    return `usage_error: ${text_en.noCommandRegisteredForInput(args)}\n${usageHint}`;
  },
  exceptionWhileRunningCommand: (exc) => formatFailure(exc),
  commandErrorResult: (err) => formatFailure(err)
};

const root = buildRouteMap({
  routes: {
    ctx: ctxRoutes,
    get: getRoutes,
    query: queryCommand,
    call: callCommand,
    overview: overviewCommand,
    search: searchCommand,
    related: relatedCommand,
    template: templateCommand,
    logs: logsCommand,
    check: checkCommand,
    diagnose: diagnoseCommand,
    upgrade: upgradeCommand
  },
  docs: {
    brief: 'Manage Home Assistant instances',
    fullDescription: `Manage Home Assistant instances

hactl uses one active connection profile (context) at a time. Create a long-lived access
token in your Home Assistant profile, then set up a context (see \`hactl ctx --help\`):

  hactl ctx set home --url https://ha.example.ts.net --install haos
  hactl ctx token-set home
  hactl ctx use home
  hactl ctx verify

Then read with \`hactl get\` and \`hactl query\`, act with \`hactl call\` and see what happened with
\`hactl logs\`. Try Jinja with \`hactl template\`. \`hactl overview\` summarizes the instance,
\`hactl search\` finds resources by text and \`hactl related\` shows what refers to one.
\`hactl check\` validates YAML without applying it, and \`hactl diagnose\` summarizes instance
health or collects details about one target.

\`get\`, \`overview\`, \`search\`, \`related\`, \`logs\`, \`template\`, \`check\` and \`diagnose\`
only read. Use \`call\` for actions that change the instance.
\`query\` only calls services Home Assistant marks as requiring a response; it relies on the
integration not to change the instance.
\`ctx\` and \`upgrade\` change only this machine.
Every command and group has its own \`--help\` with its behavior, output and examples.

Command results go to standard output as JSON, except that \`hactl logs\` prints plain text
and \`hactl template\` prints string results as text. Help and version information are text.

A failure prints nothing on standard output, except that a lost \`hactl logs --follow\` fails
after the lines it already printed. Standard error starts with a stable code and
a message, sometimes followed by a \`hint:\` line. The exit code is 252 for bad flags or
arguments, 251 for an unknown command, and 1 otherwise.

For headless runs, set HACTL_CONTEXT to an existing context. A non-empty HACTL_TOKEN then
replaces the keychain token for that context only. See \`hactl ctx --help\`.

Error codes:
${Object.entries(errorMeanings)
  .map(([code, meaning]) => `  ${code.padEnd(23)}${meaning}`)
  .join('\n')}`
  }
});

export const app = buildApplication<HactlContext>(root, {
  name: 'hactl',
  scanner: { caseStyle: 'allow-kebab-for-camel' },
  localization: { text },
  versionInfo: { currentVersion: pkg.version },
  determineExitCode: (exc) =>
    exc instanceof UsageError ? ExitCode.InvalidArgument : ExitCode.CommandRunError
});
