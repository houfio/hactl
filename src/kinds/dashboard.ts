import { type } from 'arktype';
import { configHash, referencesOf, type ReferenceRule } from '../apply/store.ts';
import type { LiveRead } from '../apply/types.ts';
import {
  ConflictError,
  HaCommandError,
  HaError,
  UsageError,
  NotFoundError
} from '../core/errors.ts';
import { filterSearch, searchFlag, type ListFlags } from '../core/list.ts';
import { compact } from '../core/util.ts';
import { isObject } from '../core/util.ts';
import { parseResult } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import { entityReference } from './entity.ts';
import { defineKind, type HaEnv, type WriteEnv, type WriteMethods } from './kind.ts';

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

interface DashboardSummary {
  readonly id: string;
  readonly itemId?: string;
  readonly title?: string;
  readonly icon?: string;
  readonly sidebar?: boolean;
  readonly requireAdmin?: boolean;
  readonly mode: 'storage' | 'yaml';
}

interface DashboardMeta {
  readonly title: string | null;
  readonly icon: string | null;
  readonly sidebar: boolean;
  readonly requireAdmin: boolean;
}

interface DashboardData {
  readonly meta: DashboardMeta;
  readonly body: unknown;
}

const metaOf = (dashboard: DashboardSummary): DashboardMeta => ({
  title: dashboard.title ?? null,
  icon: dashboard.icon ?? null,
  sidebar: dashboard.sidebar ?? true,
  requireAdmin: dashboard.requireAdmin ?? false
});

type DashboardBody = Readonly<Record<string, unknown>> | string;

type DashboardReadResult =
  | { readonly absent: true }
  | {
      readonly absent: false;
      readonly body: DashboardBody;
      readonly hash: string;
    };

async function listDashboards(session: HaSession): Promise<DashboardSummary[]> {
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
async function assertNotRecoveryMode(session: HaSession): Promise<void> {
  const config = parseResult(recoveryConfigSchema, await session.send('get_config'), 'get_config');
  if (config.recovery_mode === true) {
    throw new HaError(
      'Home Assistant is in recovery mode, where stored dashboard bodies are hidden',
      'Exit recovery mode before reading or editing dashboard bodies.'
    );
  }
}

/** Only HA's exact `config_not_found` on a storage dashboard establishes a missing body. */
async function readDashboardBody(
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
const dashboardForm = (data: DashboardData): Record<string, unknown> => ({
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

const dashboardRead = async (
  env: WriteEnv,
  id: string
): Promise<LiveRead<Record<string, unknown>, DashboardLive>> => {
  await assertNotRecoveryMode(env.session);
  const entries = await listDashboards(env.session);
  const dashboard = entries.find((item) => item.id === id);
  if (dashboard === undefined) {
    return { absent: true } as const;
  }
  const read = await readDashboardBody(env.session, dashboard, false);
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
    }
  };
};

function chartTarget(id: string) {
  // A Recorder series may outlive its source entity.
  return id.includes(':') ? { kind: 'statistic' } : { kind: 'entity', fallback: 'statistic' };
}

function dashboardReferences(body: unknown, rules: Readonly<Record<string, ReferenceRule>>) {
  return referencesOf(body, {
    ...rules,
    entity: {
      ...entityReference,
      target(id, card, parent) {
        const graphEntry =
          parent?.key === 'entities' && parent.owner['type'] === 'statistics-graph';
        return card['type'] === 'statistic' || graphEntry ? chartTarget(id) : undefined;
      }
    },
    entities: {
      ...entityReference,
      target: (id, card) => (card['type'] === 'statistics-graph' ? chartTarget(id) : undefined)
    }
  });
}

const dashboardWrite: WriteMethods<
  Record<string, unknown>,
  DashboardLive,
  DashboardData,
  Record<string, unknown>
> = {
  canCreate: true,
  canDelete: true,

  // HA only requires a hyphen on create, which the check hook enforces.
  checkId() {},

  read: dashboardRead,

  async prepare(_id, file, _live, referenceRules) {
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
      refs: isObject(body) ? dashboardReferences(body, referenceRules) : []
    };
  },

  async check({ session }, id, operation, _live, desired) {
    if (operation !== 'create' || desired === undefined) {
      return;
    }
    const meta = desired.write.meta;
    if (meta.title === null) {
      throw new UsageError('creating a dashboard requires "title" in the file');
    }
    if (!id.includes('-')) {
      throw new UsageError(`dashboard URL path "${id}" must contain a hyphen`);
    }
    if ((await panels(session)).has(id)) {
      throw new ConflictError(
        `Home Assistant already serves a panel at "${id}"`,
        'Choose a different URL path, or remove the panel that owns it.'
      );
    }
  },

  async write({ session }, id, desired, live) {
    if (desired === undefined) {
      // planApply only plans deletes of present items.
      if (live.absent) {
        throw new HaError(`dashboard "${id}" does not exist`);
      }
      const { itemId } = live.raw;
      await session.send('lovelace/dashboards/delete', { dashboard_id: itemId });
      return {};
    }
    const next = desired.write;
    if (live.absent) {
      await session.send('lovelace/dashboards/create', {
        url_path: id,
        mode: 'storage',
        title: next.meta.title,
        ...(next.meta.icon === null ? {} : { icon: next.meta.icon }),
        require_admin: next.meta.requireAdmin,
        show_in_sidebar: next.meta.sidebar
      });
      if (next.body !== null && next.body !== undefined) {
        try {
          await session.send('lovelace/config/save', { url_path: id, config: next.body });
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
    const { itemId, data: liveData } = live.raw;
    if (!isMetaSame(liveData.meta, next.meta)) {
      await session.send('lovelace/dashboards/update', {
        dashboard_id: itemId,
        title: next.meta.title,
        icon: next.meta.icon,
        require_admin: next.meta.requireAdmin,
        show_in_sidebar: next.meta.sidebar
      });
    }
    if (next.body === null || next.body === undefined) {
      if (liveData.body !== null && liveData.body !== undefined) {
        await session.send('lovelace/config/delete', { url_path: id });
      }
    } else if (!bodiesSame(liveData.body, next.body)) {
      await session.send('lovelace/config/save', { url_path: id, config: next.body });
    }
    return {};
  }
};

const dashboardSearch = (row: DashboardSummary) => ({ id: row.id, name: row.title, texts: [] });
async function dashboards({ session }: HaEnv) {
  await assertNotRecoveryMode(session);
  return listDashboards(session);
}

async function storedDashboards(env: HaEnv) {
  return (await dashboards(env))
    .filter((entry) => entry.mode === 'storage')
    .map((entry) =>
      Object.assign(dashboardSearch(entry), {
        async load() {
          const read = await readDashboardBody(env.session, entry, false);
          return read.absent ? null : read.body;
        }
      })
    );
}

export const dashboard = defineKind({
  documents: {
    bodyKey: 'config',
    list: storedDashboards,
    references: dashboardReferences
  },
  search: async (env: HaEnv) => (await dashboards(env)).map(dashboardSearch),
  name: 'dashboard',
  brief: 'storage dashboards only',
  get: {
    brief: 'List named dashboards, or show one dashboard body',
    help: `Without a URL path, prints a JSON array of named dashboards sorted by "id" (the URL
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
is the SHA-256 of that file form's canonical JSON — the guard for
apply. Unset fields are left out. Any other read error fails.

In Home Assistant's recovery mode, reading a body fails with ha_error because HA
hides stored bodies. YAML-mode dashboards are readable here but cannot be edited with
\`hactl apply dashboard\`.

Pass "hash" as --if-hash <sha256> to \`hactl apply dashboard <url-path>\`.

Review the output before sharing it.`,
    examples: [
      `hactl get dashboard`,
      `hactl get dashboard --limit 5`,
      `hactl get dashboard energy-overview`
    ],
    idBrief: 'Dashboard URL path',
    idPlaceholder: 'url-path',
    flags: { search: searchFlag('URL path and title') },
    check(flags: ListFlags & { search?: string }, id) {
      if (id !== undefined && flags.search !== undefined)
        throw new UsageError('--search requires a list');
    },
    list: async (env, flags: ListFlags & { search?: string }) => {
      return filterSearch(await dashboards(env), flags.search, dashboardSearch).map((entry) =>
        compact({ id: entry.id, title: entry.title, mode: entry.mode })
      );
    },
    summary: ['id', 'title', 'mode'],
    one: async (env, id) => {
      const live = await dashboardRead(env, id);
      if (live.absent) {
        throw new NotFoundError(
          `dashboard "${id}" does not exist`,
          'Run `hactl get dashboard` to list named dashboards. The default dashboard is not managed by hactl.'
        );
      }
      return compact({
        id,
        mode: live.raw.mode,
        hash: live.hash,
        ...live.form
      });
    }
  },
  write: {
    order: 4,
    exampleId: 'wall-panel',
    deleteHelp: 'Only storage dashboards can be removed. YAML dashboards are read-only.',
    help: 'Use the URL path of a storage dashboard. Supply title, icon, sidebar, requireAdmin and config (omit config for no saved body). Creation needs a title and a hyphenated path not used by another panel. YAML dashboards are read-only. For statistic and statistics-graph cards, use hactl get statistic to verify external or retired series. Other entity fields still require entities.',
    input: { type: 'file', example: 'title: Wall panel' },
    ...dashboardWrite
  },
  sync: {
    folder: 'dashboards',
    inventory: async (env: HaEnv) =>
      (await storedDashboards(env)).map(({ id, load }) => ({
        id,
        verify: async () => {
          await load();
          return true;
        }
      })),
    representation:
      'Storage dashboard settings and saved body as YAML. Use the URL path of a named dashboard, not the default or a YAML dashboard.',
    order: 9,
    item: '<url-path>'
  }
});
