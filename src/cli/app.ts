import {
  ArgumentParseError,
  buildApplication,
  buildRouteMap,
  ExitCode,
  text_en,
  version,
  type ApplicationText
} from '@stricli/core';
import pkg from '../../package.json' with { type: 'json' };
import { applyCommand } from '../commands/apply.ts';
import { callCommand } from '../commands/call.ts';
import { checkCommand } from '../commands/check.ts';
import { ctxRoutes } from '../commands/ctx/index.ts';
import { getRoutes } from '../commands/get.ts';
import { historyCommand } from '../commands/history.ts';
import { logbookCommand } from '../commands/logbook.ts';
import { logsCommand } from '../commands/logs.ts';
import { overviewCommand } from '../commands/overview.ts';
import { relatedCommand } from '../commands/related.ts';
import { restartCommand } from '../commands/restart.ts';
import { searchCommand } from '../commands/search.ts';
import { syncRoutes } from '../commands/sync.ts';
import { templateCommand } from '../commands/template.ts';
import { tracesCommand } from '../commands/traces.ts';
import { upgradeCommand } from '../commands/upgrade.ts';
import { watchCommand } from '../commands/watch.ts';
import { HactlError, UsageError } from '../core/errors.ts';
import { errorMessage } from '../core/util.ts';
import type { HactlContext } from './context.ts';
import { errorMeanings, formatError } from './diagnostics.ts';
import { helpIntegration, helpRow } from './help.ts';

const usageHint = 'hint: Add `--help` to see the usage.';

function formatFailure(exc: unknown): string {
  if (exc instanceof HactlError) {
    return formatError(exc);
  }
  const message = errorMessage(exc);
  return `internal_error: ${message}\nhint: Report it at https://github.com/houfio/hactl/issues.`;
}

/** Every failure starts with a stable code: hactl's own errors as is, stricli's parse errors as `usage_error`. */
const text: ApplicationText = {
  ...text_en,
  exceptionWhileParsingArguments(exc, ansiColor) {
    if (exc instanceof ArgumentParseError && exc.exception instanceof HactlError) {
      return formatError(exc.exception);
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
    call: callCommand,
    restart: restartCommand,
    overview: overviewCommand,
    search: searchCommand,
    related: relatedCommand,
    traces: tracesCommand,
    logbook: logbookCommand,
    history: historyCommand,
    watch: watchCommand,
    template: templateCommand,
    logs: logsCommand,
    check: checkCommand,
    apply: applyCommand,
    sync: syncRoutes,
    upgrade: upgradeCommand
  },
  docs: {
    brief: 'Manage Home Assistant instances',
    fullDescription: `Connect Home Assistant OS
  hactl ctx set home --url https://ha.example.com --install haos
  hactl ctx token-set home
  hactl ctx use home
  hactl ctx verify
Create a long-lived token in your profile. For containers see hactl ctx --help.

Explore (read only)
  overview    Instance health and counts     search    Find IDs
  get         List or inspect resources      related   Follow links between IDs

Troubleshoot (read only)
  history     Recorded states                logbook   Activity by time
  traces      Automation and script runs     watch     Live events
  logs        System and app logs            check     Validate YAML
  template    Render Jinja

Change Home Assistant
  call        Run a service                  restart   Restart and wait
  apply       Edit one item                  sync push Apply workspace changes
  Preview with --dry-run except for restart. Some services only return data.

Manage locally
  ctx         Connection profiles            sync pull Export to a workspace
  upgrade     Replace the standalone binary

Use hactl <command> --help for examples and options. Use --version for the build.

Output and errors
  JSON except logs (text), watch (NDJSON) and string template results (text).
  Only the active token is redacted. Review output before sharing it.
  Failures leave stdout empty except lines already streamed by watch or logs
  --follow. Stderr starts with a code and message, then an optional hint.
  Exit: 0 success, 251 unknown command, 252 invalid input, 1 other failure.

Headless use
  Set HACTL_CONTEXT to a saved profile. A non-empty HACTL_TOKEN overrides
  its keychain token. See hactl ctx --help for selection rules.

Error codes
${Object.entries(errorMeanings)
  .map(([code, meaning]) => helpRow(code, meaning))
  .join('\n')}`
  }
});

export const app = buildApplication<HactlContext>(
  root,
  {
    name: 'hactl',
    scanner: { caseStyle: 'allow-kebab-for-camel', allowArgumentEscapeSequence: true },
    localization: { text },

    determineExitCode: (exc) =>
      exc instanceof UsageError ? ExitCode.InvalidArgument : ExitCode.CommandRunError
  },
  {
    help: helpIntegration(),
    helpAll: helpIntegration(true),
    version: version({ brief: 'Print version', info: { currentVersion: pkg.version } })
  }
);
