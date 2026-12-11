import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { configHash, referencesOfDashboard } from '../apply/store.ts';
import type { KindAdapter } from '../apply/types.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import {
  ConflictError,
  HaCommandError,
  HaError,
  UsageError,
  NotFoundError
} from '../cli/errors.ts';
import { checkListFlags, listFlags, type ListFlags } from '../cli/list.ts';
import { compact } from '../cli/util.ts';
import { isObject } from '../cli/util.ts';
import { parseResult, withHa } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import { resolveActiveContext } from '../local/active.ts';
import type { Concept } from './index.ts';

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

export type DashboardReadResult =
  | { readonly absent: true }
  | {
      readonly absent: false;
      readonly body: DashboardBody;
      readonly hash: string;
    };

export async function listDashboards(session: HaSession): Promise<DashboardSummary[]> {
  const raw = await session.send('lovelace/dashboards/list');
  const entries = parseResult(dashboardListSchema, raw, 'lovelace/dashboards/list');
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

/** HA hides stored dashboard bodies in recovery mode. */
export async function assertNotRecoveryMode(session: HaSession): Promise<void> {
  const config = parseResult(recoveryConfigSchema, await session.send('get_config'), 'get_config');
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
  dashboard: DashboardSummary,
  checkRecovery = true
): Promise<DashboardReadResult> {
  if (checkRecovery) {
    await assertNotRecoveryMode(session);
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

/** get_panels covers every served URL path, including built-in panels and YAML-mode dashboards. */
async function panels(session: HaSession): Promise<ReadonlySet<string>> {
  const raw = await session.send('get_panels');
  return new Set(Object.keys(parseResult(panelsSchema, raw, 'get_panels')));
}

const isMetaSame = (a: DashboardMeta, b: DashboardMeta): boolean =>
  a.title === b.title &&
  a.icon === b.icon &&
  a.sidebar === b.sidebar &&
  a.requireAdmin === b.requireAdmin;

const bodiesSame = (a: unknown, b: unknown): boolean => configHash(a) === configHash(b);

const dashboardFileFields = new Set(['title', 'icon', 'sidebar', 'requireAdmin', 'config']);

/** The file form of a stored dashboard: { title, icon, sidebar, requireAdmin, config? }. */
export const dashboardForm = (data: DashboardData): Record<string, unknown> => ({
  title: data.meta.title,
  icon: data.meta.icon,
  sidebar: data.meta.sidebar,
  requireAdmin: data.meta.requireAdmin,
  ...(data.body === null || data.body === undefined ? {} : { config: data.body })
});

interface DashboardLive {
  readonly itemId: string;
  readonly mode: 'storage' | 'yaml';
  readonly data: DashboardData;
}

/** Parses the file's metadata block; replace semantics fill defaults for absent fields. */
const dashboardMetaOf = (file: Record<string, unknown>): DashboardMeta => {
  const text = (key: 'title' | 'icon'): string | null => {
    const value = file[key];
    if (value === undefined || value === null) {
      return null;
    }
    if (typeof value !== 'string') {
      throw new UsageError(`dashboard field "${key}" must be a string or null`);
    }
    return value;
  };
  const flag = (key: 'sidebar' | 'requireAdmin', fallback: boolean): boolean => {
    const value = file[key];
    if (value === undefined || value === null) {
      return fallback;
    }
    if (typeof value !== 'boolean') {
      throw new UsageError(`dashboard field "${key}" must be a boolean`);
    }
    return value;
  };
  return {
    title: text('title'),
    icon: text('icon'),
    sidebar: flag('sidebar', true),
    requireAdmin: flag('requireAdmin', false)
  };
};

export const dashboardAdapter: KindAdapter = {
  kind: 'dashboard',
  input: 'file',
  canCreate: true,
  canDelete: true,

  // HA only requires a hyphen on create, which the check hook enforces.
  checkId() {},

  async read({ session }, id) {
    await assertNotRecoveryMode(session!);
    const dashboards = await listDashboards(session!);
    const dashboard = dashboards.find((item) => item.id === id);
    if (dashboard === undefined) {
      return { absent: true };
    }
    const read = await readDashboardBody(session!, dashboard, false);
    const data: DashboardData = {
      meta: metaOf(dashboard),
      body: read.absent ? null : read.body
    };
    const form = dashboardForm(data);
    return {
      absent: false,
      form,
      hash: configHash(form),
      readOnly: dashboard.mode === 'storage' ? undefined : 'in YAML mode',
      raw: {
        itemId: dashboard.itemId ?? id,
        mode: dashboard.mode,
        data
      } satisfies DashboardLive
    };
  },

  async prepare(_env, _id, input) {
    const file = input as Record<string, unknown>;
    for (const key of Object.keys(file)) {
      if (!dashboardFileFields.has(key)) {
        throw new UsageError(
          `unknown dashboard field "${key}": allowed are ${[...dashboardFileFields].join(', ')}`
        );
      }
    }
    const meta = dashboardMetaOf(file);
    const body = 'config' in file ? file['config'] : null;
    const desired: DashboardData = { meta, body: body ?? null };
    return {
      form: dashboardForm(desired),
      write: desired,
      refs: isObject(body) ? referencesOfDashboard(body) : []
    };
  },

  async check({ session }, id, operation, _live, desired) {
    if (operation !== 'create') {
      return;
    }
    const meta = (desired!.write as DashboardData).meta;
    if (meta.title === null) {
      throw new UsageError('creating a dashboard requires "title" in the file');
    }
    if (!id.includes('-')) {
      throw new UsageError(`dashboard URL path "${id}" must contain a hyphen`);
    }
    if ((await panels(session!)).has(id)) {
      throw new ConflictError(
        `Home Assistant already serves a panel at "${id}"`,
        'Choose a different URL path, or remove the panel that owns it.'
      );
    }
  },

  async write({ session }, id, desired, live) {
    if (desired === undefined) {
      const { itemId } = live.raw as DashboardLive;
      await session!.send('lovelace/dashboards/delete', { dashboard_id: itemId });
      return {};
    }
    const next = desired.write as DashboardData;
    if (live.absent) {
      await session!.send('lovelace/dashboards/create', {
        url_path: id,
        mode: 'storage',
        title: next.meta.title,
        ...(next.meta.icon === null ? {} : { icon: next.meta.icon }),
        require_admin: next.meta.requireAdmin,
        show_in_sidebar: next.meta.sidebar
      });
      if (next.body !== null && next.body !== undefined) {
        try {
          await session!.send('lovelace/config/save', { url_path: id, config: next.body });
        } catch (error) {
          const detail = error instanceof Error ? `: ${error.message}` : '';
          throw new HaError(
            `created dashboard "${id}", but saving its body failed${detail}`,
            'Re-running the same apply completes it.'
          );
        }
      }
      return {};
    }
    const { itemId, data: liveData } = live.raw as DashboardLive;
    if (!isMetaSame(liveData.meta, next.meta)) {
      await session!.send('lovelace/dashboards/update', {
        dashboard_id: itemId,
        title: next.meta.title,
        icon: next.meta.icon,
        require_admin: next.meta.requireAdmin,
        show_in_sidebar: next.meta.sidebar
      });
    }
    if (next.body === null || next.body === undefined) {
      if (liveData.body !== null && liveData.body !== undefined) {
        await session!.send('lovelace/config/delete', { url_path: id });
      }
    } else if (!bodiesSame(liveData.body, next.body)) {
      await session!.send('lovelace/config/save', { url_path: id, config: next.body });
    }
    return {};
  }
};

export const dashboardsCommand = buildCommand<ListFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List named dashboards, or show one dashboard body',
    fullDescription: `List named dashboards, or show one dashboard body

Without a URL path, prints a JSON array of named dashboards sorted by "id" (the URL
path): { "id", "title", "mode" } where "mode" is "storage" or "yaml", or [] if none
exist.

--limit caps the sorted list. --count prints {"count": n}. Neither works with a URL
path, and they cannot be combined.

With a URL path, resolves that exact path in Home Assistant's dashboard list and fails
with not_found if absent. The default dashboard is not in that list and is never
targeted. For a listed dashboard, prints { "id", "mode", "hash", "title", "icon",
"sidebar", "requireAdmin", "config" }: everything after "hash" is exactly the file
\`hactl apply dashboard <url-path> --file\` accepts — "config" is the saved body
(a mapping, or a raw string if HA stored one), omitted when no body is saved. "hash"
is the SHA-256 of that file form's canonical JSON — the value "verified" hashes in
apply. Unset fields are left out. Any other read error fails.

In Home Assistant's recovery mode, reading a body fails with ha_error because HA
hides stored bodies. YAML-mode dashboards are readable here but cannot be edited with
\`hactl apply dashboard\`.

Pass "hash" as --if-hash <sha256> to \`hactl apply dashboard <url-path>\`.

Review the output before sharing it.

  hactl get dashboards
  hactl get dashboards --limit 5
  hactl get dashboards energy-overview`
  },
  parameters: {
    flags: { ...listFlags },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Dashboard URL path from `hactl get dashboards`',
          placeholder: 'url-path',
          parse: String,
          optional: true
        }
      ]
    }
  },
  async func(this: HactlContext, flags, urlPath) {
    checkListFlags(flags, urlPath);
    const active = await resolveActiveContext(this);
    await withHa(
      this,
      async ({ session }) => {
        const value = await (async () => {
          if (urlPath === undefined) {
            await assertNotRecoveryMode(session);
            const dashboards = await listDashboards(session);
            if (flags.count === true) {
              return { count: dashboards.length };
            }
            const items = dashboards.map((dashboard) =>
              compact({ id: dashboard.id, title: dashboard.title, mode: dashboard.mode })
            );
            return flags.limit === undefined ? items : items.slice(0, flags.limit);
          }
          const live = await dashboardAdapter.read({ context: this, active, session }, urlPath);
          if (live.absent) {
            throw new NotFoundError(
              `dashboard "${urlPath}" does not exist`,
              'Run `hactl get dashboards` to list named dashboards. The default dashboard is not managed by hactl.'
            );
          }
          const { mode } = live.raw as { mode: DashboardSummary['mode'] };
          return compact({
            id: urlPath,
            mode,
            hash: live.hash,
            ...(live.form as Record<string, unknown>)
          });
        })();
        printJson(this, value);
      },
      active
    );
  }
});

export const dashboard: Concept = {
  name: 'dashboard',
  plural: 'dashboards',
  brief: 'storage dashboards only',
  get: dashboardsCommand,
  apply: { adapter: dashboardAdapter, order: 4 },
  sync: { folder: 'dashboards', file: 'yaml', order: 4 }
};
