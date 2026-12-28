import { NotFoundError } from '../core/errors.ts';
import {
  checkDiagnosticsFlags,
  filterSearch,
  searchFlag,
  filterFlag,
  type ListFlags
} from '../core/list.ts';
import { byId, compact, text } from '../core/util.ts';
import { getDiagnostics } from '../ha/http.ts';
import type { deviceRegistry } from '../ha/schemas.ts';
import { areaTexts } from './area.ts';
import { type KindDefinition, defineKind, type GetEnv, type HaEnv } from './kind.ts';
import {
  checkRegistryFilter,
  registryEditHelp,
  registrySync,
  registryWrite,
  restriction,
  type Restriction
} from './registry.ts';

interface Device {
  readonly id: string;
  readonly name?: string;
  readonly area?: string;
  readonly manufacturer?: string;
  readonly model?: string;
  readonly integrations: readonly string[];
  readonly labels?: readonly string[];
  readonly disabled?: Restriction;
  readonly via?: string;
  readonly entryType?: string;
}

function deviceDomains(identifiers: unknown): readonly string[] {
  return [
    ...new Set(
      (Array.isArray(identifiers) ? identifiers : [])
        .map((pair) => (Array.isArray(pair) ? pair[0] : undefined))
        .filter((domain): domain is string => typeof domain === 'string')
    )
  ].sort();
}

export function toDevices(registry: typeof deviceRegistry.infer): Device[] {
  return registry
    .map((device) =>
      compact({
        id: device.id,
        name: device.name_by_user ?? device.name ?? undefined,
        area: device.area_id ?? undefined,
        manufacturer: device.manufacturer ?? undefined,
        model: device.model ?? undefined,
        integrations: deviceDomains(device.identifiers),
        labels: device.labels,
        disabled: restriction(device.disabled_by),
        via: device.via_device_id ?? undefined,
        entryType: device.entry_type ?? undefined
      })
    )
    .sort(byId);
}

interface DeviceFlags extends ListFlags {
  readonly search?: string;
  readonly area?: string;
  readonly diagnostics?: boolean;
}

/** The --diagnostics id-mode output, or undefined for the normal item print. */
async function diagnosticsOf(env: GetEnv, id: string): Promise<unknown> {
  const read = env.read;
  const [registry, entries, offered] = await Promise.all([
    read('deviceRegistry'),
    read('configEntries'),
    read('diagnostics')
  ]);
  const device = registry.find((candidate) => candidate.id === id);
  if (device === undefined) {
    throw new NotFoundError(`device "${id}" does not exist`);
  }
  const domainOf = new Map(entries.map((entry) => [entry.entry_id, entry.domain]));
  const handlers = new Map(offered.map((item) => [item.domain, item.handlers]));
  const wanted = (device.config_entries ?? [])
    .map((entry) => ({ entry, domain: domainOf.get(entry) }))
    .filter(
      (item): item is { entry: string; domain: string } =>
        item.domain !== undefined && handlers.get(item.domain)?.device === true
    )
    .sort((a, b) => a.entry.localeCompare(b.entry));
  if (wanted.length === 0) {
    throw new NotFoundError(`device "${id}" offers no diagnostics`);
  }
  return Promise.all(
    wanted.map(async ({ entry, domain }) => ({
      entry,
      domain,
      diagnostics: await getDiagnostics(env.context.fetch, env.active, entry, device.id)
    }))
  );
}

const ids = async (env: HaEnv): Promise<ReadonlySet<string>> =>
  new Set((await env.read('deviceRegistry')).map((device) => device.id));

const searchItem = (texts: ReturnType<typeof areaTexts>) => (entry: Device) => ({
  id: entry.id,
  name: entry.name,
  area: entry.area,
  texts: texts(entry.area)
});

export const device = defineKind({
  name: 'device' as const,
  get: {
    brief: 'List devices, or show one',
    help: `Prints a JSON array of devices sorted by "id", or [] if none match. With an ID, prints
one object or fails with not_found. Disabled devices are listed.
Fields: "id", "name", "area", "manufacturer", "model", "integrations" (sorted domains
from the device's identifiers), "via" (the parent device's ID, for one behind a
bridge) and "entryType" (e.g. "service"). Unavailable fields are omitted. An ID adds
"labels" when available and "disabled" if the device is disabled: true for a user's
choice, "integration", or "config_entry" or "device" when it is off because of that.
--config then has false, as it describes the device's own setting.

Use a domain with hactl get integration --domain <domain> to find config entry IDs.

--area keeps devices assigned to that area. An unknown area fails with not_found.
--limit caps the list. --count prints {"count": n} for all matches. Neither can be used
with an ID, and they cannot be combined.

--diagnostics needs a device ID and prints a JSON array with one
{ "entry", "domain", "diagnostics" } item, sorted by entry, per config entry of
the device that offers device diagnostics — each diagnostics download as Home
Assistant returns it, unredacted beyond what the integration itself redacts.
The read needs an admin token, can be several megabytes, and fails with
not_found when no entry of the device offers device diagnostics.`,
    examples: [
      `hactl get device --area kitchen`,
      `hactl get device 3f9c0b7e1a2d4c5e8f6a7b8c9d0e1f2a --diagnostics`
    ],
    idBrief: 'Device ID',
    flags: {
      search: searchFlag('ID, name and area ID or name'),
      area: filterFlag('Only devices in this area', 'id'),
      diagnostics: {
        type: 'switch',
        brief: "Print the device's diagnostics downloads (admin token, needs an ID)"
      }
    },
    check: (flags, id) => checkDiagnosticsFlags(flags, id, [flags.search, flags.area]),
    list: async (env, flags) => {
      const [registry, areas] = await Promise.all([
        env.read('deviceRegistry'),
        flags.area !== undefined || flags.search !== undefined ? env.read('areaRegistry') : []
      ]);
      checkRegistryFilter('area', flags.area, areas);
      const filtered = toDevices(registry).filter(
        (entry) => flags.area === undefined || entry.area === flags.area
      );
      return flags.search === undefined
        ? filtered
        : filterSearch(filtered, flags.search, searchItem(areaTexts(areas)));
    },
    summary: ['id', 'name', 'area', 'manufacturer', 'model', 'integrations', 'via', 'entryType'],
    one: async (env, id, flags) => (flags.diagnostics === true ? diagnosticsOf(env, id) : undefined)
  },
  write: {
    order: 9,
    exampleId: '0123456789abcdef0123456789abcdef',
    help: registryEditHelp('device'),
    input: { type: 'file', example: 'name: Desk switch' },
    ...registryWrite('device')
  },
  sync: {
    ...registrySync('device', 7),
    // HA's own `name`: the file's `name` already shows `name_by_user`.
    header(live) {
      const raw = live.raw as Record<string, unknown>;
      const manufacturer = text(raw['manufacturer']);
      const model = text(raw['model']);
      const name = text(raw['name']);
      if (manufacturer === undefined && model === undefined && name === undefined) {
        return undefined;
      }
      const lead = [manufacturer, model].filter((part) => part !== undefined).join(' ');
      const domains = deviceDomains(raw['identifiers']);
      return `${[lead, name ?? ''].filter((part) => part !== '').join(', ')}${
        domains.length === 0 ? '' : ` (${domains.join(', ')})`
      }`;
    }
  },
  reference: { keys: ['device_id'], ids },
  related: { ids },
  async search(env) {
    const [areas, devices] = await Promise.all([
      env.read('areaRegistry'),
      env.read('deviceRegistry')
    ]);
    return toDevices(devices)
      .filter((entry) => entry.disabled === undefined)
      .map(searchItem(areaTexts(areas)));
  }
} satisfies KindDefinition<DeviceFlags, Device>);
