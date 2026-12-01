import {
  ArgumentParseError,
  buildApplication,
  buildRouteMap,
  text_en,
  type ApplicationText
} from '@stricli/core';
import pkg from '../package.json' with { type: 'json' };
import { configRoutes } from './commands/config/index.ts';
import { ctxRoutes } from './commands/ctx/index.ts';
import type { HactlContext } from './context.ts';
import { HactlError } from './errors.ts';

const usageHint = 'hint: Add --help to the command to see its usage.';

function formatFailure(exc: unknown): string {
  if (exc instanceof HactlError) {
    return exc.format();
  }
  const message = exc instanceof Error ? exc.message : String(exc);
  return `internal_error: ${message}\nhint: This is a bug in hactl; report it with the command you ran.`;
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
  routes: { ctx: ctxRoutes, config: configRoutes },
  docs: { brief: 'Manage Home Assistant instances' }
});

export const app = buildApplication<HactlContext>(root, {
  name: 'hactl',
  scanner: { caseStyle: 'allow-kebab-for-camel' },
  localization: { text },
  // No getLatestVersion: hactl is not published, so there is nothing to check against.
  versionInfo: { currentVersion: pkg.version }
});
