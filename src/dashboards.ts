import { type } from 'arktype';
import type { ActiveContext } from './active.ts';
import { parseResult } from './commands/get/read.ts';
import { configHash, referencesOf, type Reference } from './config-store.ts';
import { AdminRequiredError, HaCommandError, HaError, NotFoundError } from './errors.ts';
import { redactData, redactText } from './redact.ts';
import { compact } from './resources.ts';
import type { Secret } from './secret.ts';
import type { HaSession } from './ws.ts';

const dashboardEntrySchema = type({
  url_path: 'string',
  mode: "'storage' | 'yaml'",
  'title?': 'string | null'
});

const dashboardListSchema = dashboardEntrySchema.array();

const recoveryConfigSchema = type({
  'recovery_mode?': 'boolean'
});

export interface DashboardSummary {
  readonly id: string;
  readonly title?: string;
  readonly mode: 'storage' | 'yaml';
}

export type DashboardBody = Readonly<Record<string, unknown>> | string;

const dashboardBuiltInActions = new Set([
  'none',
  'more-info',
  'toggle',
  'navigate',
  'url',
  'call-service',
  'perform-action',
  'assist',
  'fire-dom-event'
]);

/** Literal references in a dashboard body, excluding Lovelace's built-in `action` keywords. */
export function dashboardReferencesOf(config: unknown): Reference[] {
  return referencesOf(config).filter(
    (ref) =>
      !(
        ref.kind === 'service' &&
        (ref.path === 'action' || ref.path.endsWith('.action')) &&
        dashboardBuiltInActions.has(ref.id)
      )
  );
}

/** Redacts a dashboard body, treating raw string bodies as free text so YAML credential fields are hidden. */
export function redactDashboardBody(body: DashboardBody, token: Secret): unknown {
  return typeof body === 'string' ? redactText(body, token) : redactData(body, token);
}

export type DashboardReadResult =
  | { readonly absent: true }
  | { readonly absent: false; readonly body: DashboardBody; readonly hash: string };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Named dashboards from HA's dashboard list, sorted by URL path (`id`). */
export async function listDashboards(
  session: HaSession,
  token: Secret
): Promise<DashboardSummary[]> {
  const raw = await session.send('lovelace/dashboards/list');
  const entries = parseResult(dashboardListSchema, raw, 'lovelace/dashboards/list', token);
  return entries
    .map((entry) =>
      compact({
        id: entry.url_path,
        title: entry.title ?? undefined,
        mode: entry.mode
      })
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Resolves an exact `url_path` in HA's named dashboard list; never falls back to the default dashboard. */
export async function findDashboard(
  session: HaSession,
  token: Secret,
  urlPath: string
): Promise<DashboardSummary> {
  const dashboards = await listDashboards(session, token);
  const found = dashboards.find((item) => item.id === urlPath);
  if (found === undefined) {
    throw new NotFoundError(
      `dashboard "${urlPath}" does not exist`,
      'Run `hactl get dashboards` to list named dashboards. The default dashboard is not managed by hactl.'
    );
  }
  return found;
}

/** Refuses dashboard body reads and writes in recovery mode, where HA hides stored bodies. */
export async function assertNotRecoveryMode(session: HaSession, token: Secret): Promise<void> {
  const config = parseResult(
    recoveryConfigSchema,
    await session.send('get_config'),
    'get_config',
    token
  );
  if (config.recovery_mode === true) {
    throw new HaError(
      'Home Assistant is in recovery mode, where stored dashboard bodies are hidden',
      'Exit recovery mode before reading or editing dashboard bodies.'
    );
  }
}

/**
 * Reads a listed dashboard's body. Only HA's exact "No config found." `config_not_found`
 * response for a storage-mode dashboard establishes a missing body; any other error fails.
 */
export async function readDashboardBody(
  session: HaSession,
  token: Secret,
  dashboard: DashboardSummary,
  checkRecovery = true
): Promise<DashboardReadResult> {
  if (checkRecovery) {
    await assertNotRecoveryMode(session, token);
  }
  try {
    // force: true bypasses HA's root-mtime YAML cache so edits to !include'd files are read.
    const raw = await session.send('lovelace/config', { url_path: dashboard.id, force: true });
    if (!isPlainObject(raw) && typeof raw !== 'string') {
      throw new HaError(
        `lovelace/config returned an unexpected body for dashboard "${dashboard.id}"`
      );
    }
    return { absent: false, body: raw, hash: configHash(raw) };
  } catch (error) {
    if (
      dashboard.mode === 'storage' &&
      error instanceof HaCommandError &&
      error.haCode === 'config_not_found' &&
      error.message === 'lovelace/config failed: No config found.'
    ) {
      return { absent: true };
    }
    throw error;
  }
}

export async function saveDashboardBody(
  session: HaSession,
  active: ActiveContext,
  urlPath: string,
  body: DashboardBody
): Promise<void> {
  try {
    await session.send('lovelace/config/save', { url_path: urlPath, config: body });
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'unauthorized') {
      throw new AdminRequiredError(
        'Home Assistant refused lovelace/config/save: it needs an admin token',
        active.source === 'env'
          ? 'Set HACTL_TOKEN to a long-lived access token from a Home Assistant administrator.'
          : `Store an admin token with \`hactl ctx token-set ${active.context.name}\`.`
      );
    }
    throw error;
  }
}
