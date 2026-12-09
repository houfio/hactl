import { type } from 'arktype';
import type { ActiveContext } from './active.ts';
import { configHash } from './config-store.ts';
import {
  AdminRequiredError,
  ConflictError,
  HaCommandError,
  HaError,
  NotFoundError
} from './errors.ts';
import { parseResult } from './ha.ts';
import { redactData, redactText } from './redact.ts';
import { compact } from './resources.ts';
import type { Secret } from './secret.ts';
import { partialWrite, type StorageAdapter } from './storage-items.ts';
import { isObject } from './util.ts';
import type { HaSession } from './ws.ts';

const dashboardEntrySchema = type({
  'id?': 'string',
  url_path: 'string',
  mode: "'storage' | 'yaml'",
  'title?': 'string | null',
  'icon?': 'string',
  'require_admin?': 'boolean',
  'show_in_sidebar?': 'boolean'
});

const dashboardListSchema = dashboardEntrySchema.array();

const panelsSchema = type({ '[string]': 'unknown' });

const recoveryConfigSchema = type({
  'recovery_mode?': 'boolean'
});

export interface DashboardSummary {
  readonly id: string;
  readonly itemId?: string;
  readonly title?: string;
  readonly icon?: string;
  readonly sidebar?: boolean;
  readonly requireAdmin?: boolean;
  readonly mode: 'storage' | 'yaml';
}

export interface DashboardMeta {
  readonly title: string | null;
  readonly icon: string | null;
  readonly sidebar: boolean;
  readonly requireAdmin: boolean;
}

export interface DashboardData {
  readonly meta: DashboardMeta;
  readonly body: unknown;
}

export const metaOf = (dashboard: DashboardSummary): DashboardMeta => ({
  title: dashboard.title ?? null,
  icon: dashboard.icon ?? null,
  sidebar: dashboard.sidebar ?? true,
  requireAdmin: dashboard.requireAdmin ?? false
});

export type DashboardBody = Readonly<Record<string, unknown>> | string;

/** Raw string bodies redact as free text so YAML credential fields are hidden. */
export function redactDashboardBody(body: DashboardBody, token: Secret): unknown {
  return typeof body === 'string' ? redactText(body, token) : redactData(body, token);
}

export type DashboardReadResult =
  | { readonly absent: true }
  | {
      readonly absent: false;
      readonly body: DashboardBody;
      readonly hash: string;
    };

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
        itemId: entry.id,
        title: entry.title ?? undefined,
        icon: entry.icon,
        sidebar: entry.show_in_sidebar,
        requireAdmin: entry.require_admin,
        mode: entry.mode
      })
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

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

/** HA hides stored dashboard bodies in recovery mode. */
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

/** Only HA's exact `config_not_found` on a storage dashboard establishes a missing body. */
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
    const raw = await session.send('lovelace/config', {
      url_path: dashboard.id,
      force: true
    });
    if (!isObject(raw) && typeof raw !== 'string') {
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

const adminHint = (active: ActiveContext): string =>
  active.source === 'env'
    ? 'Set HACTL_TOKEN to a long-lived access token from a Home Assistant administrator.'
    : `Store an admin token with \`hactl ctx token-set ${active.context.name}\`.`;

/** Dashboard writes are admin-gated, so HA's `unauthorized` maps to the admin-token hint. */
async function adminSend(
  session: HaSession,
  active: ActiveContext,
  command: string,
  message?: Record<string, unknown>
): Promise<unknown> {
  try {
    return await session.send(command, message);
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'unauthorized') {
      throw new AdminRequiredError(
        `Home Assistant refused ${command}: it needs an admin token`,
        adminHint(active)
      );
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
  await adminSend(session, active, 'lovelace/config/save', {
    url_path: urlPath,
    config: body
  });
}

/** get_panels covers every served URL path, including built-in panels and YAML-mode dashboards. */
async function panels(session: HaSession, token: Secret): Promise<ReadonlySet<string>> {
  const raw = await session.send('get_panels');
  return new Set(Object.keys(parseResult(panelsSchema, raw, 'get_panels', token)));
}

export const dashboardAdapter: StorageAdapter = {
  kind: 'dashboard',

  // HA only requires a hyphen on create, which the apply caller enforces.
  checkId() {},

  async inspect(session, token, urlPath) {
    await assertNotRecoveryMode(session, token);
    const dashboards = await listDashboards(session, token);
    const dashboard = dashboards.find((item) => item.id === urlPath);
    if (dashboard === undefined) {
      return { absent: true };
    }
    const read = await readDashboardBody(session, token, dashboard, false);
    const data: DashboardData = {
      meta: metaOf(dashboard),
      body: read.absent ? null : read.body
    };
    return {
      absent: false,
      item: {
        itemId: dashboard.itemId ?? urlPath,
        data,
        hash: configHash(data)
      },
      readOnly: dashboard.mode === 'storage' ? undefined : 'in YAML mode'
    };
  },

  async checkCollision(session, token, urlPath) {
    if ((await panels(session, token)).has(urlPath)) {
      throw new ConflictError(
        `Home Assistant already serves a panel at "${urlPath}"`,
        'Choose a different URL path, or remove the panel that owns it.'
      );
    }
  },

  async create(session, active, urlPath, desired) {
    const { meta, body } = desired as DashboardData;
    await adminSend(session, active, 'lovelace/dashboards/create', {
      url_path: urlPath,
      mode: 'storage',
      title: meta.title,
      ...(meta.icon === null ? {} : { icon: meta.icon }),
      require_admin: meta.requireAdmin,
      show_in_sidebar: meta.sidebar
    });
    if (body !== null && body !== undefined) {
      try {
        await saveDashboardBody(session, active, urlPath, body as DashboardBody);
      } catch (error) {
        await partialWrite(
          dashboardAdapter,
          session,
          active.token,
          urlPath,
          'created',
          error as {
            message?: unknown;
          }
        );
      }
    }
  },

  async update(session, active, item, urlPath, desired) {
    const live = item.data as DashboardData;
    const next = desired as DashboardData;
    if (!isMetaSame(live.meta, next.meta)) {
      await adminSend(session, active, 'lovelace/dashboards/update', {
        dashboard_id: item.itemId,
        title: next.meta.title,
        icon: next.meta.icon,
        require_admin: next.meta.requireAdmin,
        show_in_sidebar: next.meta.sidebar
      });
    }
    if (next.body === null || next.body === undefined) {
      if (live.body !== null && live.body !== undefined) {
        await adminSend(session, active, 'lovelace/config/delete', {
          url_path: urlPath
        });
      }
    } else if (!bodiesSame(live.body, next.body)) {
      await saveDashboardBody(session, active, urlPath, next.body as DashboardBody);
    }
  },

  async delete(session, active, item) {
    await adminSend(session, active, 'lovelace/dashboards/delete', {
      dashboard_id: item.itemId
    });
  }
};

const isMetaSame = (a: DashboardMeta, b: DashboardMeta): boolean =>
  a.title === b.title &&
  a.icon === b.icon &&
  a.sidebar === b.sidebar &&
  a.requireAdmin === b.requireAdmin;

const bodiesSame = (a: unknown, b: unknown): boolean => configHash(a) === configHash(b);
