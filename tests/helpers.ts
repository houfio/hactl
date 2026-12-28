import { rmSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli/app.ts';
import { tokenScrubbedOutput, type HactlContext } from '../src/cli/context.ts';
import { sha256 } from '../src/core/util.ts';
import type { ToolResult } from '../src/ha/run.ts';
import type { Connect } from '../src/ha/socket.ts';
import type { ConfigScope, SshRunner } from '../src/ha/ssh.ts';
import type { HttpStream } from '../src/ha/stream.ts';
import { tarBytes } from '../src/ha/tar.ts';
import type { Keychain } from '../src/local/keychain/index.ts';
import { Secret } from '../src/local/secret.ts';

const tempDirs: string[] = [];
process.once('exit', () => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

/** A folder that lasts until the test process ends. */
export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'hactl-test-'));
  tempDirs.push(dir);
  return dir;
}

export class FakeKeychain implements Keychain {
  readonly tokens = new Map<string, string>();

  get = async (context: string): Promise<Secret | undefined> => {
    const value = this.tokens.get(context);
    return value === undefined ? undefined : new Secret(value);
  };

  set = async (context: string, token: Secret): Promise<void> => {
    this.tokens.set(context, token.reveal());
  };

  delete = async (context: string): Promise<void> => {
    this.tokens.delete(context);
  };
}

interface RunOptions {
  readonly home: string;
  readonly stdin?: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly keychain?: Keychain;
  readonly tokenInput?: string;
  readonly openBrowser?: (url: string) => Promise<void>;
  readonly fetch?: FakeFetch;
  readonly ssh?: FakeSsh;
  readonly ha?: FakeHa;
  readonly httpStream?: HttpStream;
  readonly stdoutClosed?: () => Promise<void>;
  readonly onInterrupt?: HactlContext['onInterrupt'];
  readonly binary?: string;
  readonly platform?: string;
  readonly now?: Temporal.Instant;
}

interface RunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly json: () => unknown;
}

interface RecordedRequest {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/** Answers every request with `respond`; with none set, every request fails like a refused connection. */
export class FakeFetch {
  readonly requests: RecordedRequest[] = [];
  respond: (request: RecordedRequest) => Response | Promise<Response> = () => {
    throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
  };

  fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = { url: String(input), init };
    this.requests.push(request);
    return this.respond(request);
  }) as typeof fetch;
}

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Answers each remote command from `respond`; unmatched commands exit 0 with no output. */
export class FakeSsh {
  readonly calls: {
    readonly target: string;
    readonly command: string;
    readonly input?: Uint8Array;
  }[] = [];
  respond: (command: string) => Partial<{ code: number; stdout: string; stderr: string }> =
    () => ({});
  respondBytes: (command: string, input?: Uint8Array) => Partial<ToolResult> = () => ({});

  run: SshRunner = async (target, command, input) => {
    this.calls.push({ target, command, ...(input === undefined ? {} : { input }) });
    // The tar upload carries stdin; the tree export is the one no-input binary read.
    if (input !== undefined || command.includes('tar -cf -')) {
      return { code: 0, stdout: Buffer.alloc(0), stderr: '', ...this.respondBytes(command, input) };
    }
    const r = this.respond(command);
    return { code: 0, stderr: '', ...r, stdout: Buffer.from(r.stdout ?? '', 'utf8') };
  };
}

// --- Stateful fake Home Assistant -------------------------------------------

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'unnamed';

let nextId = 0;
const genId = (): string => `gen-${++nextId}`;

/** HA stores a posted config with `service` step keys renamed to `action`, recursively. */
function renameServiceAsHa(value: unknown): unknown {
  const skip = new Set(['data', 'data_template', 'target', 'variables', 'event_data', 'fields']);
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      return v.map(walk);
    }
    if (typeof v !== 'object' || v === null) {
      return v;
    }
    const input = v as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(input).map(([key, item]) => [
        key === 'service' && !Object.hasOwn(input, 'action') ? 'action' : key,
        skip.has(key) ? item : walk(item)
      ])
    );
  };
  return walk(value);
}

/** HA's save normalization: automation/scene gain `id`, automation section keys go plural. */
export function saveAsHa(kind: string, id: string, body: unknown): Record<string, unknown> {
  const raw = body as Record<string, unknown>;
  if (kind === 'scene') {
    return { id, ...raw };
  }
  const input = renameServiceAsHa(raw) as Record<string, unknown>;
  if (kind === 'script') {
    return input;
  }
  const stored: Record<string, unknown> = { id };
  const plural: Record<string, string> = {
    trigger: 'triggers',
    condition: 'conditions',
    action: 'actions'
  };
  for (const [key, value] of Object.entries(input)) {
    stored[plural[key] ?? key] = value;
  }
  return stored;
}

interface HaErrorObject {
  readonly code: string;
  readonly message: string;
  readonly translation_key?: string;
}

const notFound = (message: string): HaErrorObject => ({ code: 'not_found', message });

/** The fixture data a fake HA instance starts from. */
interface HaData {
  states: Record<string, unknown>[];
  entities: Record<string, unknown>[];
  devices: Record<string, unknown>[];
  areas: Record<string, unknown>[];
  floors: Record<string, unknown>[];
  labels: Record<string, unknown>[];
  services: Record<string, unknown>;
  entries: Record<string, unknown>[];
}

/** Loads the checked-in fixtures into a mutable store shape. */
async function loadHaData(): Promise<HaData> {
  const read = async (file: string): Promise<unknown> =>
    JSON.parse(await readFile(new URL(`fixtures/ha/${file}.json`, import.meta.url), 'utf8'));
  const [states, entities, devices, areas, floors, labels, services, entries] = await Promise.all(
    [
      'states',
      'entity_registry',
      'device_registry',
      'area_registry',
      'floor_registry',
      'label_registry',
      'services',
      'config_entries'
    ].map(read)
  );
  return {
    states: states as HaData['states'],
    entities: entities as HaData['entities'],
    devices: devices as HaData['devices'],
    areas: areas as HaData['areas'],
    floors: floors as HaData['floors'],
    labels: labels as HaData['labels'],
    services: services as HaData['services'],
    entries: entries as HaData['entries']
  };
}

interface HelperItem {
  readonly id: string;
  readonly domain: string;
  settings: Record<string, unknown>;
}

interface DashboardItem {
  readonly itemId: string;
  url_path: string;
  title: string;
  icon: string | null;
  require_admin: boolean;
  show_in_sidebar: boolean;
  mode: 'storage' | 'yaml';
  body: Record<string, unknown> | string | null;
}

/**
 * HA-behaving state behind `FakeHa`/`FakeFetch`: registries, helpers, dashboards and
 * editor configs mutate on writes; anything not covered here falls back to `results`.
 */
class HaStore {
  readonly states: Record<string, unknown>[];
  readonly entities: Record<string, unknown>[];
  readonly devices: Record<string, unknown>[];
  readonly areas: Record<string, unknown>[];
  readonly floors: Record<string, unknown>[];
  readonly labels: Record<string, unknown>[];
  readonly services: Record<string, unknown>;
  readonly entries: Record<string, unknown>[];
  readonly configs = new Map<string, Record<string, unknown>>();
  readonly helpers = new Map<string, HelperItem>();
  readonly dashboards = new Map<string, DashboardItem>();
  recoveryMode = false;
  panels: Record<string, unknown> = {};
  traces: unknown = [];
  traceContexts: Record<string, unknown> = {};
  trace: Record<string, unknown> = {};
  repairs: unknown = { issues: [] };
  related: Record<string, Record<string, string[]>> = {};
  /** `validate_config` answers per block (`triggers`/`conditions`/`actions`); unset blocks are valid. */
  configValidation: Record<
    string,
    {
      valid: boolean;
      error: string | null;
      errors?: { message: string; path: (string | number)[] }[];
    }
  > = {};
  history: unknown = [];
  logbook: unknown = [];
  addons: { slug: string }[] = [];
  translations: Record<string, unknown> = { resources: {} };
  diagnosticsSupport: { domain: string; handlers: { config_entry: boolean; device: boolean } }[] =
    [];
  /** Diagnostics downloads keyed by `<entry-id>` or `<entry-id>/<device-id>`. */
  diagnostics: Record<string, unknown> = {};

  /** Pushes a state with the bookkeeping fields HA always sends. */
  pushState(entityId: string, state: string, attributes: Record<string, unknown> = {}): void {
    this.states.push({
      entity_id: entityId,
      state,
      attributes,
      last_changed: '2026-12-01T14:00:00.000000+00:00',
      last_reported: '2026-12-01T14:00:00.000000+00:00',
      last_updated: '2026-12-01T14:00:00.000000+00:00',
      context: { id: genId(), parent_id: null, user_id: null }
    });
  }

  constructor(data: HaData) {
    this.states = data.states;
    this.entities = data.entities;
    this.devices = data.devices;
    this.areas = data.areas;
    this.floors = data.floors;
    this.labels = data.labels;
    this.services = data.services;
    this.entries = data.entries;
  }

  /** HA only takes sensors that have a state and measure the right thing. */
  private checkAreaSensors(message: Record<string, unknown>): void {
    for (const measure of ['temperature', 'humidity']) {
      const id = message[`${measure}_entity_id`];
      if (id == null) continue;
      const state = this.states.find((s) => s['entity_id'] === id);
      const attributes = state?.['attributes'] as Record<string, unknown> | undefined;
      if (attributes?.['device_class'] !== measure)
        throw {
          code: 'invalid_info',
          message: `Entity ${String(id)} ${state ? `is not a ${measure} sensor` : 'does not exist'}`
        } satisfies HaErrorObject;
    }
  }

  private registry(kind: string): Record<string, unknown>[] {
    return {
      area: this.areas,
      floor: this.floors,
      label: this.labels,
      entity: this.entities,
      device: this.devices
    }[kind] as Record<string, unknown>[];
  }

  private freeId(records: readonly Record<string, unknown>[], field: string, base: string): string {
    const ids = new Set(records.map((record) => String(record[field])));
    let id = base;
    for (let n = 2; ids.has(id); n += 1) {
      id = `${base}_${n}`;
    }
    return id;
  }

  /** Handles one WebSocket command; throw an HaErrorObject to answer success:false. */
  command(type: string, message: Record<string, unknown>): unknown {
    const list = /^config\/(entity|device|area|floor|label)_registry\/list$/.exec(type);
    if (list) {
      if (list[1] !== 'entity') return this.registry(list[1]!);
      // Only the entity registry list omits aliases.
      return this.registry(list[1]!).map((entry) => {
        const { aliases: _a, ...rest } = entry;
        return rest;
      });
    }
    if (type === 'get_states') return this.states;
    if (type === 'get_services') return this.services;
    if (type === 'get_config') return { recovery_mode: this.recoveryMode };
    if (type === 'validate_config') {
      return Object.fromEntries(
        ['triggers', 'conditions', 'actions']
          .filter((block) => Object.hasOwn(message, block))
          .map((block) => [
            block,
            this.configValidation[block] ?? { valid: true, error: null, errors: [] }
          ])
      );
    }
    if (type === 'get_panels') return this.panels;
    if (type === 'config_entries/get') return message['type_filter'] ? [] : this.entries;
    if (type === 'manifest/list') return [];
    if (type === 'entity/source') return {};
    if (type === 'repairs/list_issues') return this.repairs;
    if (type === 'trace/list') return this.traces;
    if (type === 'trace/contexts') return this.traceContexts;
    if (type === 'history/history_during_period') return this.history;
    if (type === 'logbook/get_events') return this.logbook;
    if (type === 'frontend/get_translations') return this.translations;
    if (type === 'diagnostics/list') return this.diagnosticsSupport;
    if (type === 'supervisor/api') {
      if ((message['endpoint'] as string) === '/addons') {
        return { addons: this.addons };
      }
      throw notFound('unknown endpoint');
    }
    if (type === 'trace/get') {
      const found = this.trace[`${message['domain']}.${message['item_id']}`];
      if (found === undefined) {
        throw notFound('The trace could not be found.');
      }
      return found;
    }
    if (type === 'search/related') {
      return this.related[`${message['item_type']}:${message['item_id']}`] ?? {};
    }
    if (type === 'config/entity_registry/get') {
      const entry = this.entities.find((e) => e['entity_id'] === message['entity_id']);
      if (entry === undefined) {
        throw notFound('Entity not found');
      }
      return entry;
    }
    if (type === 'config/entity_registry/get_entries') {
      const ids = (message['entity_ids'] ?? []) as string[];
      return Object.fromEntries(
        ids.map((id) => [id, this.entities.find((entry) => entry['entity_id'] === id) ?? null])
      );
    }
    if (type === 'extract_from_target') {
      return { referenced_entities: this.extractFromTarget(message['target']) };
    }
    const regCreate = /^config\/(area|floor|label)_registry\/create$/.exec(type);
    if (regCreate) {
      const kind = regCreate[1]!;
      if (kind === 'area') this.checkAreaSensors(message);
      const records = this.registry(kind);
      const field = `${kind}_id`;
      const record = {
        // HA fills the record's other fields with empty defaults.
        aliases: [],
        labels: [],
        picture: null,
        icon: null,
        floor_id: null,
        humidity_entity_id: null,
        temperature_entity_id: null,
        color: null,
        description: null,
        level: null,
        created_at: 0,
        modified_at: 0,
        [field]: this.freeId(records, field, slug(String(message['name']))),
        ...message
      };
      records.push(record);
      return record;
    }
    const regUpdate = /^config\/(entity|device|area|floor|label)_registry\/update$/.exec(type);
    if (regUpdate) {
      const kind = regUpdate[1]!;
      const field =
        kind === 'entity' ? 'entity_id' : kind === 'device' ? 'device_id' : `${kind}_id`;
      // Device records key their id as `id`; the update param is `device_id`.
      const record = this.registry(kind).find(
        (entry) => entry[kind === 'device' ? 'id' : field] === message[field]
      );
      if (record === undefined) {
        throw notFound('Registry entry not found');
      }
      if (kind === 'area') this.checkAreaSensors(message);
      const enabled = message['disabled_by'] === null && record['disabled_by'] != null;
      for (const [key, value] of Object.entries(message)) {
        if (key === 'id' || key === 'type') {
          continue;
        }
        if (key === 'new_entity_id') {
          record['entity_id'] = value;
        } else if (value === null) {
          delete record[key];
        } else {
          record[key] = value;
        }
      }
      if (kind !== 'entity') return record;
      const entry = this.entries.find((e) => e['entry_id'] === record['config_entry_id']);
      const reload =
        entry?.['supports_unload'] === false ? { require_restart: true } : { reload_delay: 30 };
      return { entity_entry: record, ...(enabled && reload) };
    }
    const regDelete = /^config\/(area|floor|label)_registry\/delete$/.exec(type);
    if (regDelete) {
      const kind = regDelete[1]!;
      const records = this.registry(kind!);
      const index = records.findIndex((entry) => entry[`${kind}_id`] === message[`${kind}_id`]);
      if (index < 0) {
        throw notFound('Registry entry not found');
      }
      records.splice(index, 1);
      return null;
    }
    if (type === 'config/entity_registry/remove') {
      const index = this.entities.findIndex((e) => e['entity_id'] === message['entity_id']);
      if (index < 0) {
        throw notFound('Entity not found');
      }
      this.entities.splice(index, 1);
      return null;
    }
    const helper = /^(input_\w+|counter|timer|schedule)\/(list|create|update|delete)$/.exec(type);
    if (helper) {
      return this.helperCommand(helper[1]!, helper[2]!, message);
    }
    if (type === 'lovelace/dashboards/list') {
      // HA omits null icon/title from the list entries.
      return [...this.dashboards.values()].map(({ body: _b, itemId, ...item }) =>
        Object.fromEntries(Object.entries({ id: itemId, ...item }).filter(([, v]) => v !== null))
      );
    }
    if (type === 'lovelace/dashboards/create') {
      if (this.dashboards.has(String(message['url_path']))) {
        throw { code: 'unknown_error', message: 'Url path already exists' };
      }
      const item: DashboardItem = {
        itemId: genId(),
        url_path: String(message['url_path']),
        title: String(message['title'] ?? ''),
        icon: (message['icon'] as string | null) ?? null,
        require_admin: (message['require_admin'] as boolean) ?? false,
        show_in_sidebar: (message['show_in_sidebar'] as boolean) ?? false,
        mode: 'storage',
        body: null
      };
      this.dashboards.set(item.url_path, item);
      return { id: item.itemId, url_path: item.url_path };
    }
    if (type === 'lovelace/dashboards/update' || type === 'lovelace/dashboards/delete') {
      const item = [...this.dashboards.values()].find((d) => d.itemId === message['dashboard_id']);
      if (item === undefined) {
        throw notFound('Dashboard not found');
      }
      if (type.endsWith('/delete')) {
        this.dashboards.delete(item.url_path);
        return null;
      }
      if (message['title'] !== undefined) item.title = String(message['title']);
      if (message['icon'] !== undefined) item.icon = message['icon'] as string | null;
      if (message['require_admin'] !== undefined) {
        item.require_admin = Boolean(message['require_admin']);
      }
      if (message['show_in_sidebar'] !== undefined) {
        item.show_in_sidebar = Boolean(message['show_in_sidebar']);
      }
      return { id: item.itemId, url_path: item.url_path };
    }
    if (type === 'lovelace/config') {
      const item = this.dashboards.get(String(message['url_path']));
      if (item === undefined || item.body === null) {
        throw { code: 'config_not_found', message: 'No config found.' };
      }
      return item.body;
    }
    if (type === 'lovelace/config/save') {
      const item = this.dashboards.get(String(message['url_path']));
      if (item === undefined) {
        throw notFound('Dashboard not found');
      }
      item.body = message['config'] as DashboardItem['body'];
      return null;
    }
    if (type === 'lovelace/config/delete') {
      const item = this.dashboards.get(String(message['url_path']));
      if (item !== undefined) {
        item.body = null;
      }
      return null;
    }
    if (type === 'call_service') {
      this.applyService(message);
      return { context: { id: genId() } };
    }
    if (type === 'config_entries/get_single') {
      const entry = this.entries.find((e) => e['entry_id'] === message['entry_id']);
      if (entry === undefined) {
        throw notFound('Config entry not found');
      }
      return { config_entry: entry };
    }
    if (type === 'energy/get_prefs') throw { code: 'not_found', message: 'No prefs' };
    throw { code: 'unknown_command', message: 'Unknown command.' };
  }

  private helperCommand(domain: string, op: string, message: Record<string, unknown>): unknown {
    const list = [...this.helpers.values()].filter((item) => item.domain === domain);
    if (op === 'list') {
      return list.map((item) => item.settings);
    }
    const idField = `${domain}_id`;
    if (op === 'create') {
      const id = this.freeId(
        this.entities.filter((e) => String(e['entity_id']).startsWith(`${domain}.`)),
        'entity_id',
        String(message['name'] ?? 'helper')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
      );
      const { id: _i, type: _t, ...fields } = message;
      const settings = { id, ...fields };
      this.helpers.set(`${domain}.${id}`, { id, domain, settings });
      this.entities.push({
        entity_id: `${domain}.${id}`,
        platform: domain,
        unique_id: id,
        id: genId()
      });
      return { id };
    }
    const item = this.helpers.get(`${domain}.${String(message[idField] ?? message['id'])}`);
    if (item === undefined) {
      throw notFound('Item not found');
    }
    if (op === 'update') {
      const { [idField]: _i, id: _n, type: _t, ...changes } = message;
      Object.assign(item.settings, changes);
      return item.settings;
    }
    this.helpers.delete(`${domain}.${item.id}`);
    const index = this.entities.findIndex(
      (e) => e['platform'] === domain && e['unique_id'] === item.id
    );
    if (index >= 0) {
      this.entities.splice(index, 1);
    }
    return null;
  }

  private extractFromTarget(target: unknown): string[] {
    const t = (target ?? {}) as Record<string, unknown>;
    const ids = new Set<string>();
    const add = (v: unknown) => {
      for (const id of [v].flat().filter((x): x is string => typeof x === 'string')) {
        ids.add(id);
      }
    };
    add(t['entity_id']);
    const areas = new Set([t['area_id']].flat().filter((x): x is string => typeof x === 'string'));
    const devices = new Set(
      [t['device_id']].flat().filter((x): x is string => typeof x === 'string')
    );
    for (const floor of [t['floor_id']].flat().filter((x): x is string => typeof x === 'string')) {
      for (const area of this.areas.filter((a) => a['floor_id'] === floor)) {
        areas.add(String(area['area_id']));
      }
    }
    const labels = new Set(
      [t['label_id']].flat().filter((x): x is string => typeof x === 'string')
    );
    for (const device of this.devices) {
      if (areas.has(String(device['area_id']))) {
        devices.add(String(device['id']));
      }
    }
    for (const entry of this.entities) {
      const area =
        entry['area_id'] ?? this.devices.find((d) => d['id'] === entry['device_id'])?.['area_id'];
      if (
        devices.has(String(entry['device_id'])) ||
        (area !== undefined && areas.has(String(area))) ||
        (entry['labels'] as string[] | undefined)?.some((label) => labels.has(label)) === true
      ) {
        ids.add(String(entry['entity_id']));
      }
    }
    if (t['entity_id'] === 'all' || t['label_id'] === 'all' || t['area_id'] === 'all') {
      for (const state of this.states) {
        ids.add(String(state['entity_id']));
      }
    }
    return [...ids];
  }

  private applyService(message: Record<string, unknown>): void {
    for (const id of this.extractFromTarget(
      message['target'] ?? { entity_id: message['entity_id'] }
    )) {
      const state = this.states.find((s) => s['entity_id'] === id);
      if (state !== undefined) {
        const service = String(message['service']);
        state['state'] =
          service === 'turn_off' ? 'off' : service === 'turn_on' ? 'on' : state['state'];
      }
    }
  }

  /** Answers one HTTP request against the store; `undefined` means unhandled. */
  http(url: string, init: RequestInit | undefined): Response | undefined {
    const method = init?.method ?? 'GET';
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    if (path === '/api/config') {
      return jsonResponse({
        version: '2026.12.0',
        state: 'RUNNING',
        components: ['config'],
        location_name: 'Home',
        unit_system: {},
        time_zone: 'UTC',
        config_dir: '/config'
      });
    }
    const editor = /^\/api\/config\/(automation|script|scene)\/config\/(.+)$/.exec(path);
    if (editor) {
      const [, kind, id] = editor;
      const key = `${kind!}:${id!}`;
      if (method === 'POST') {
        this.configs.set(key, saveAsHa(kind!, id!, JSON.parse(String(init?.body))));
        return jsonResponse({ result: 'ok' });
      }
      if (method === 'DELETE') {
        this.configs.delete(key);
        return jsonResponse({ result: 'ok' });
      }
      return this.configs.has(key)
        ? jsonResponse(this.configs.get(key))
        : jsonResponse({ message: 'Resource not found' }, 404);
    }
    const entryApi = /^\/api\/config\/config_entries\/entry\/(.+?)(\/.*)?$/.exec(path);
    if (entryApi) {
      const entry = this.entries.find((e) => e['entry_id'] === entryApi[1]);
      if (entry === undefined) {
        return jsonResponse({ message: 'not found' }, 404);
      }
      if (method === 'DELETE') {
        this.entries.splice(this.entries.indexOf(entry), 1);
        return jsonResponse({ require_restart: false });
      }
      if (method === 'POST') {
        return jsonResponse({ require_restart: false });
      }
      return jsonResponse({ config_entry: entry });
    }
    const service = /^\/api\/services\/([a-z0-9_]+)\/([a-z0-9_]+)(?:\?return_response)?$/.exec(
      path
    );
    if (service && method === 'POST') {
      const domain = this.services[service[1]!] as Record<string, unknown> | undefined;
      if (domain?.[service[2]!] === undefined) {
        return new Response('400: Bad Request', { status: 400 });
      }
      const data = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const targets = this.extractFromTarget({ entity_id: data['entity_id'] ?? 'all' });
      for (const id of targets) {
        const state = this.states.find((s) => s['entity_id'] === id);
        if (state !== undefined) {
          state['state'] =
            service[2] === 'turn_off' ? 'off' : service[2] === 'turn_on' ? 'on' : state['state'];
        }
      }
      const changed = this.states.filter((s) => targets.includes(String(s['entity_id'])));
      return url.includes('return_response')
        ? jsonResponse({ changed_states: changed, service_response: {} })
        : jsonResponse(changed);
    }
    if (path === '/api/config/core/check_config' && method === 'POST') {
      return jsonResponse({ result: 'valid', errors: null, warnings: null });
    }
    const diag = /^\/api\/diagnostics\/config_entry\/([^/]+?)(?:\/device\/([^/]+))?$/.exec(path);
    if (diag) {
      const key = diag[2] === undefined ? diag[1]! : `${diag[1]}/${diag[2]}`;
      const payload = this.diagnostics[key];
      return payload === undefined
        ? jsonResponse({ message: 'not found' }, 404)
        : jsonResponse(payload);
    }
    return undefined;
  }
}

// --- FakeHa ------------------------------------------------------------------

/**
 * Plays HA's side of the WebSocket API: auth with `token`, then `failures`/`results`
 * overrides, then the stateful `store`, then unknown_command. `mode` simulates
 * broken servers.
 */
export class FakeHa {
  readonly urls: string[] = [];
  readonly sent: Record<string, unknown>[] = [];
  token = 'abc.def.ghi';
  results: Record<string, unknown> = {};
  failures: Record<string, string | { code: string; message: string; translation_key?: string }> =
    {};
  /** Runs when a command arrives, before it is answered. */
  onCommand: (command: string, message?: Record<string, unknown>) => void = () => undefined;
  /** Sends an event to the subscriber. */
  emit: (event: unknown) => void = () => undefined;
  /** Drops the connection. */
  drop: () => void = () => undefined;
  mode: 'normal' | 'refuse' | 'silent' | 'garbage' = 'normal';
  /** The events of `render_template`, sent after its result. */
  events: unknown[] = [];
  /** The first event of `system_log/subscribe_raw`. */
  logs: string[] = [];
  pong = true;
  /** Runs once the first log event is delivered. */
  onLogs: () => void = () => undefined;
  closes = 0;
  readonly store: HaStore | undefined;

  constructor(store?: HaStore) {
    this.store = store;
  }

  connect: Connect = (url, events) => {
    this.urls.push(url);
    const later = (action: () => void) => void Promise.resolve().then(action);
    const reply = (message: unknown) => later(() => events.received(JSON.stringify(message)));
    this.drop = () => events.closed('connection reset');
    if (this.mode === 'refuse') {
      later(() => events.closed('connect ECONNREFUSED'));
    } else if (this.mode === 'garbage') {
      later(() => events.received('<html>'));
    } else if (this.mode === 'normal') {
      reply({ type: 'auth_required', ha_version: '2026.11.3' });
    }
    return {
      send: (data) => {
        const message = JSON.parse(data) as Record<string, unknown>;
        this.sent.push(message);
        if (message['type'] === 'auth') {
          reply({ type: message['access_token'] === this.token ? 'auth_ok' : 'auth_invalid' });
          return;
        }
        const command = String(message['type']);
        const id = message['id'];
        this.onCommand(command, message);
        const failure = this.failures[command];
        if (failure !== undefined) {
          reply({
            id,
            type: 'result',
            success: false,
            error: typeof failure === 'string' ? { code: 'x', message: failure } : failure
          });
        } else if (command === 'ping') {
          if (this.pong) {
            reply({ id, type: 'pong' });
          }
        } else if (command === 'system_log/subscribe_raw') {
          this.emit = (event) => events.received(JSON.stringify({ id, type: 'event', event }));
          reply({ id, type: 'result', success: true, result: null });
          reply({ id, type: 'event', event: this.logs });
          later(() => later(() => this.onLogs()));
        } else if (command === 'render_template') {
          reply({ id, type: 'result', success: true, result: null });
          for (const event of this.events) {
            reply({ id, type: 'event', event });
          }
        } else if (command === 'subscribe_events') {
          this.emit = (event) => events.received(JSON.stringify({ id, type: 'event', event }));
          reply({ id, type: 'result', success: true, result: null });
        } else if (command in this.results) {
          reply({ id, type: 'result', success: true, result: this.results[command] });
        } else if (this.store !== undefined) {
          try {
            reply({
              id,
              type: 'result',
              success: true,
              result: this.store.command(command, message)
            });
          } catch (error) {
            reply({ id, type: 'result', success: false, error });
          }
        } else {
          reply({
            id,
            type: 'result',
            success: false,
            error: { code: 'unknown_command', message: 'Unknown command.' }
          });
        }
      },
      close: () => {
        this.closes += 1;
      }
    };
  };
}

// --- Shared fixture ----------------------------------------------------------

export interface Setup {
  readonly home: string;
  readonly keychain: FakeKeychain;
  readonly ha: FakeHa;
  readonly fetch: FakeFetch;
  readonly ssh: FakeSsh;
  readonly store: HaStore;
  /** Runs hactl; `input` is stdin for --file -. */
  readonly run: (
    args: readonly string[],
    input?: string,
    options?: { env?: Record<string, string | undefined>; now?: Temporal.Instant; cwd?: string }
  ) => Promise<RunResult>;
}

interface SetupOptions {
  readonly mode?: 'read-only' | 'read-write';
  /** Full context list; the single-context fields are ignored when given. */
  readonly contexts?: readonly Record<string, unknown>[];
  readonly ssh?: ConfigScope;
  readonly name?: string;
  readonly url?: string;
  /** Set to also configure a project selection file in the workspace dir. */
  readonly data?: HaData;
}

/** A temp home with one context + token, a stateful HA, and a `run` shortcut. */
export async function setup(options: SetupOptions = {}): Promise<Setup> {
  const home = await tempDir();
  const folder = join(home, '.config', 'hactl');
  await mkdir(folder, { recursive: true });
  const name = options.name ?? 'home';
  const context = {
    name,
    url: options.url ?? 'https://ha.example',
    mode: options.mode ?? 'read-write',
    ssh: options.ssh
  };
  const contexts = options.contexts ?? [context];
  await writeFile(join(folder, 'contexts.json'), JSON.stringify({ contexts }));
  await writeFile(join(folder, 'config.json'), JSON.stringify({ context: name }));
  const keychain = new FakeKeychain();
  const store = new HaStore(options.data ?? (await loadHaData()));
  const ha = new FakeHa(store);
  keychain.tokens.set(name, ha.token);
  const fetch = new FakeFetch();
  fetch.respond = (request) => {
    const handled = store.http(request.url, request.init);
    if (handled !== undefined) {
      return handled;
    }
    throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
  };
  const ssh = new FakeSsh();
  const runHactl = async (
    args: readonly string[],
    input?: string,
    overrides?: { env?: Record<string, string | undefined>; now?: Temporal.Instant; cwd?: string }
  ): Promise<RunResult> =>
    hactl(args, {
      home,
      keychain,
      ha,
      fetch,
      ssh,
      ...(input === undefined ? {} : { stdin: input }),
      ...(overrides?.env === undefined ? {} : { env: overrides.env }),
      ...(overrides?.now === undefined ? {} : { now: overrides.now }),
      ...(overrides?.cwd === undefined ? {} : { cwd: overrides.cwd })
    });
  return { home, keychain, ha, fetch, ssh, store, run: runHactl };
}

/** Runs the real command tree against a fake context. */
export async function hactl(args: readonly string[], options: RunOptions): Promise<RunResult> {
  let stdout = '';
  let stderr = '';
  const proc = tokenScrubbedOutput({
    stdout: { write: (text: string) => (stdout += text) },
    stderr: { write: (text: string) => (stderr += text) }
  });
  const context: HactlContext = {
    process: proc,
    scrubToken: proc.scrubToken,
    env: options.env ?? {},
    cwd: options.cwd ?? options.home,
    homedir: options.home,
    keychain: options.keychain ?? new FakeKeychain(),
    readToken: async () => options.tokenInput ?? '',
    openBrowser:
      options.openBrowser ??
      (async () => {
        throw new Error('no browser expected');
      }),
    readStdin: async () => options.stdin ?? '',
    fetch: (options.fetch ?? new FakeFetch()).fetch,
    ssh: (options.ssh ?? new FakeSsh()).run,
    connect: (options.ha ?? new FakeHa()).connect,
    httpStream:
      options.httpStream ??
      (async () => {
        throw new Error('no log stream expected');
      }),
    stdoutClosed: options.stdoutClosed ?? (() => new Promise(() => undefined)),
    onInterrupt: options.onInterrupt ?? (() => () => undefined),
    binary: options.binary,
    platform: options.platform ?? 'linux-x64',
    now:
      options.now === undefined
        ? () => Temporal.Now.instant()
        : () => options.now as Temporal.Instant
  };
  const exitCode = await run(args, context);
  return { stdout, stderr, exitCode, json: () => JSON.parse(stdout) };
}

/** Writes an executable shell script and returns its folder, for use on PATH. */
export async function fakeTool(name: string, script: string): Promise<string> {
  const folder = await tempDir();
  const path = join(folder, name);
  await writeFile(path, `#!/bin/sh\n${script}`);
  await chmod(path, 0o755);
  return folder;
}

/** HA's answers to the registry and state commands, from `tests/fixtures/ha`. */
export async function haFixtures(): Promise<Record<string, unknown>> {
  const data = await loadHaData();
  return {
    get_states: data.states,
    'config/entity_registry/list': data.entities,
    'config/device_registry/list': data.devices,
    'config/area_registry/list': data.areas,
    'config/floor_registry/list': data.floors,
    'config/label_registry/list': data.labels,
    get_services: data.services,
    'config_entries/get': data.entries,
    // The registry list omits aliases; get_entries has none by default.
    'config/entity_registry/get_entries': {}
  };
}

// --- Component-over-SSH helpers ----------------------------------------------

interface RemoteComponent {
  readonly manifestOut: string;
  readonly archive: Buffer;
  readonly hash: string;
}

/** The remote script answers for a live component tree of `files` (path → content). */
export function remoteComponent(files: Record<string, string>): RemoteComponent {
  const entries = Object.keys(files)
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .map((path) => ({
      path,
      bytes: Buffer.from(files[path]!, 'utf8')
    }));
  const manifestOut =
    entries
      .map((entry) => `${sha256(entry.bytes)} ${entry.bytes.length} ${entry.path}`)
      .join('\n') + (entries.length === 0 ? '' : '\n');
  const hash = sha256(entries.map((entry) => `${sha256(entry.bytes)}  ${entry.path}\n`).join(''));
  const archive = tarBytes(entries);
  return { manifestOut, archive, hash };
}

/** Queues the answers to manifest calls (text ssh) in call order; the tree export is a binary call. */
export const answerManifests = (
  ssh: FakeSsh,
  ...answers: Partial<{ code: number; stdout: string; stderr: string }>[]
): void => {
  const queue = [...answers];
  ssh.respond = () => queue.shift() ?? {};
};

/** A local source tree of `files` under a temp dir. */
export async function tree(files: Record<string, string>): Promise<string> {
  const root = await tempDir();
  await Promise.all(
    Object.entries(files).map(async ([path, content]) => {
      const file = join(root, ...path.split('/'));
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(file, content);
    })
  );
  return root;
}
