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
import { redactText } from './redact.ts';
import { errorMessage } from './util.ts';

const usageHint = 'hint: Add `--help` to see the usage.';

function formatFailure(exc: unknown): string {
  if (exc instanceof UsageError) {
    return exc.format();
  }
  if (exc instanceof HactlError) {
    return redactText(exc.format());
  }
  const message = errorMessage(exc);
  return `internal_error: ${redactText(message)}\nhint: Report it at https://github.com/houfio/hactl/issues.`;
}

/** Every failure starts with a stable code: hactl's own errors as is, stricli's parse errors as `usage_error`. */
const text: ApplicationText = {
  ...text_en,
  exceptionWhileParsingArguments(exc, ansiColor) {
    if (exc instanceof ArgumentParseError && exc.exception instanceof HactlError) {
      return redactText(exc.exception.format());
    }
    return `usage_error: ${redactText(text_en.exceptionWhileParsingArguments.call(this, exc, ansiColor))}\n${usageHint}`;
  },
  noCommandRegisteredForInput(args) {
    return `usage_error: ${redactText(text_en.noCommandRegisteredForInput(args))}\n${usageHint}`;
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

Then read with \`hactl get\` and \`hactl query\`, act with \`hactl call\` and see what happened with
\`hactl logs\`, \`hactl logbook\` and \`hactl history\`. Try Jinja with \`hactl template\`.
\`hactl overview\` summarizes the instance, \`hactl search\` finds resources by text,
\`hactl related\` shows resources related to one and \`hactl traces\` follows automation
and script runs. \`hactl watch\` streams live events. \`hactl check\` validates YAML without
applying it, and \`hactl diagnose\` collects details about one entity, device or
integration. \`hactl apply\` and \`hactl rollback\` manage editor-managed
automation, script and scene configs and storage-mode dashboard bodies,
\`hactl integration\` reloads or removes config entries, and \`hactl registry\`
changes area, floor, label, entity and device metadata after a previewed approval.
\`hactl components\` exports or replaces allowlisted custom components over SSH.
\`hactl snapshot\` records a scoped baseline
and \`hactl diff\` compares the live instance against one.

\`get\`, \`overview\`, \`search\`, \`related\`, \`logs\`, \`history\`, \`logbook\`, \`traces\`,
\`watch\`, \`template\`, \`check\`, \`diagnose\`, \`snapshot\` and \`diff\` only read —
\`snapshot --out\` and \`components pull --out\` write only local files. Use \`call\`, \`apply\`, \`rollback\`,
\`integration\`, \`registry\` and \`components push\` for actions that change the instance —
\`integration delete --dry-run\` and \`registry <kind> <op> --dry-run\` only read.
\`query\` only calls services Home Assistant marks as requiring a response; it relies on the
integration to decide whether the service changes the instance.
\`sync apply\` can also change the instance. \`sync journal\` only reads local state.
\`ctx\`, \`upgrade\`, \`sync enroll\`, \`sync adopt\`, \`sync plan\` and \`sync pull\`
change only this machine.
Every command and group has its own \`--help\` with usage, behavior and output.

Command results go to standard output as JSON, except that \`hactl logs\` prints plain
text, \`hactl watch\` streams one JSON object per line (NDJSON), and \`hactl template\`
prints string results as text. Help and version information are text.

A failure prints nothing on standard output, except that a lost \`hactl logs --follow\`
or \`hactl watch\` stream fails after the lines it already printed. A \`hactl watch\`
timeout while waiting for a state also leaves earlier lines on standard output.
Standard error starts with a stable code and a message, sometimes followed by a
\`hint:\` line. In the shell, the exit status is 252 for bad flags or arguments,
251 for an unknown command, and 1 for other failures.
With \`hactl diff --exit-code\`, status 2 reports drift rather than a failure.

For headless runs, set HACTL_CONTEXT to an existing context. A non-empty HACTL_TOKEN then
replaces the keychain token for that context only. See \`hactl ctx --help\`.

Error codes:
${Object.entries(errorMeanings)
  .map(([code, meaning]) => `  ${code.padEnd(23)}${meaning}`)
  .join('\n')}

To get started, replace the example URL with your own:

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
