import {
  ArgumentParseError,
  buildApplication,
  buildRouteMap,
  ExitCode,
  text_en,
  type ApplicationText
} from '@stricli/core';
import pkg from '../package.json' with { type: 'json' };
import { applyCommand } from './commands/apply.ts';
import { callCommand } from './commands/call.ts';
import { checkCommand } from './commands/check.ts';
import { componentsRoutes } from './commands/components.ts';
import { ctxRoutes } from './commands/ctx/index.ts';
import { diagnoseCommand } from './commands/diagnose.ts';
import { diffCommand } from './commands/diff.ts';
import { getRoutes } from './commands/get/index.ts';
import { historyCommand } from './commands/history.ts';
import { integrationRoutes } from './commands/integration.ts';
import { logbookCommand } from './commands/logbook.ts';
import { logsCommand } from './commands/logs.ts';
import { overviewCommand } from './commands/overview.ts';
import { queryCommand } from './commands/query.ts';
import { registryRoutes } from './commands/registry.ts';
import { relatedCommand } from './commands/related.ts';
import { restartCommand } from './commands/restart.ts';
import { rollbackCommand } from './commands/rollback.ts';
import { searchCommand } from './commands/search.ts';
import { snapshotCommand } from './commands/snapshot.ts';
import { syncRoutes } from './commands/sync.ts';
import { templateCommand } from './commands/template.ts';
import { tracesCommand } from './commands/traces.ts';
import { upgradeCommand } from './commands/upgrade.ts';
import { watchCommand } from './commands/watch.ts';
import type { HactlContext } from './context.ts';
import { errorMeanings, HactlError, UsageError } from './errors.ts';
import { errorMessage } from './util.ts';

const usageHint = 'hint: Add `--help` to see the usage.';

function formatFailure(exc: unknown): string {
  if (exc instanceof UsageError) {
    return exc.format();
  }
  if (exc instanceof HactlError) {
    return exc.format();
  }
  const message = errorMessage(exc);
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
    integration: integrationRoutes,
    registry: registryRoutes,
    query: queryCommand,
    call: callCommand,
    restart: restartCommand,
    overview: overviewCommand,
    search: searchCommand,
    related: relatedCommand,
    snapshot: snapshotCommand,
    diff: diffCommand,
    traces: tracesCommand,
    logbook: logbookCommand,
    history: historyCommand,
    watch: watchCommand,
    template: templateCommand,
    logs: logsCommand,
    check: checkCommand,
    diagnose: diagnoseCommand,
    apply: applyCommand,
    components: componentsRoutes,
    rollback: rollbackCommand,
    sync: syncRoutes,
    upgrade: upgradeCommand
  },
  docs: {
    brief: 'Manage Home Assistant instances',
    fullDescription: `Manage Home Assistant instances

A context is a named Home Assistant connection profile. The active context is the
profile selected for the command. Create a long-lived access token in your Home
Assistant profile, then set up a context (see \`hactl ctx --help\`).

\`hactl get\`, \`overview\`, \`search\`, \`related\`, \`logs\`, \`logbook\`, \`history\`,
\`traces\`, \`watch\`, \`template\`, \`check\`, \`diagnose\`, \`snapshot\`, \`diff\` and
\`sync journal\` only read. \`snapshot --out\` and \`components pull --out\` write only
local files. \`hactl call\`, \`restart\`, \`apply\`, \`rollback\`, \`integration\`, \`registry\`,
\`components push\` and \`sync apply\` change the instance, except with \`--dry-run\`.
\`query\` calls only services HA marks as requiring a response. \`ctx\`, \`upgrade\`,
\`sync enroll\`, \`sync adopt\`, \`sync plan\` and \`sync pull\` change only this machine.
Every command and group has its own \`--help\`.

Results print as JSON, except \`logs\` (plain text), \`watch\` (one JSON object per
line) and \`template\` (string results as text). A failure prints nothing on
standard output, except a broken \`logs --follow\` or \`watch\` stream keeps the
lines it already printed. hactl prints instance data as is; only occurrences of
the active context's own token print as REDACTED. Standard error starts with a
stable code and a message, sometimes a \`hint:\` line. Exit status: 252 for bad
flags or arguments, 251 for an unknown command, 1 for other failures.
\`hactl diff --exit-code\` returns 2 on drift.

For headless runs, set HACTL_CONTEXT to an existing context. A non-empty HACTL_TOKEN
then replaces the keychain token for that context only (see \`hactl ctx --help\`).

Error codes:
${Object.entries(errorMeanings)
  .map(([code, meaning]) => `  ${code.padEnd(23)}${meaning}`)
  .join('\n')}

To get started:

  hactl ctx set home --url https://ha.example.com --install haos
  hactl ctx token-set home
  hactl ctx use home
  hactl ctx verify`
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
