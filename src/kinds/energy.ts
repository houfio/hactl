import { type } from 'arktype';
import { configHash, referencesOf } from '../apply/store.ts';
import type { LiveRead } from '../apply/types.ts';
import { HaCommandError, HaError, NotFoundError, UsageError } from '../core/errors.ts';
import { isObject } from '../core/util.ts';
import { defineKind, type GetEnv, type WriteEnv, type WriteMethods } from './kind.ts';

const singleton = { id: 'preferences', path: 'energy.yaml' };
const sections = [
  'energy_sources',
  'device_consumption',
  'device_consumption_water',
  'device_consumption_gas'
];
const guidance = `Built-in Energy dashboard, not a Lovelace dashboard. Managed lists: ${sections.join(', ')}. Use statistic IDs (including external statistics), not display names. Find IDs with hactl get statistic --search solar and inspect consumption with hactl history <id> --period day --since 30d --metric change. Apply and push replace these lists: omitted lists clear and {} clears all four. Other HA sections are preserved. Use an admin token for writes.`;
const device = type({
  '+': 'reject',
  stat_consumption: 'string',
  'name?': 'string',
  'stat_rate?': 'string',
  'included_in_stat?': 'string'
});
const common = { '+': 'reject', 'name?': 'string', 'stat_rate?': 'string' } as const;
const price = {
  'stat_cost?': 'string | null',
  'entity_energy_price?': 'string | null',
  'number_energy_price?': 'number | null'
} as const;
const power = {
  '+': 'reject',
  'stat_rate?': 'string',
  'stat_rate_inverted?': 'string',
  'stat_rate_from?': 'string',
  'stat_rate_to?': 'string'
} as const;
const source = type({
  ...common,
  ...price,
  type: "'grid'",
  'stat_energy_from?': 'string | null',
  'stat_energy_to?': 'string | null',
  'stat_compensation?': 'string | null',
  'entity_energy_price_export?': 'string | null',
  'number_energy_price_export?': 'number | null',
  'power_config?': power
})
  .or({ ...common, type: "'home'", stat_energy_to: 'string' })
  .or({
    ...common,
    type: "'solar'",
    stat_energy_from: 'string',
    'config_entry_solar_forecast?': 'string[] | null'
  })
  .or({ ...common, ...price, type: "'gas' | 'water'", stat_energy_from: 'string' })
  .or({
    ...common,
    type: "'battery'",
    'stat_energy_from?': 'string',
    'stat_energy_to?': 'string',
    'stat_energy_from_grid?': 'string',
    'stat_energy_from_solar?': 'string',
    'stat_energy_to_home?': 'string',
    'stat_energy_to_grid?': 'string',
    'stat_soc?': 'string',
    'capacity?': 'number > 0',
    'entity_capacity?': 'string',
    'power_config?': {
      ...power,
      'stat_rate_from_grid?': 'string',
      'stat_rate_from_solar?': 'string',
      'stat_rate_to_home?': 'string',
      'stat_rate_to_grid?': 'string'
    }
  });

type Form = Record<string, Record<string, unknown>[]>;

function normalize(input: unknown, live = false) {
  const invalid = (path: string): never => {
    const message = `Invalid Energy preferences: ${path}`;
    throw live ? new HaError(message) : new UsageError(message);
  };
  if (!isObject(input)) return invalid('expected a mapping');
  const unmanaged = Object.keys(input)
    .filter((key) => !sections.includes(key))
    .sort();
  if (!live && unmanaged.length) return invalid(`unknown section ${unmanaged[0]}`);
  if (live && unmanaged.length === Object.keys(input).length) return invalid('no managed sections');
  const form: Form = {};
  for (const key of sections) {
    const list = Object.hasOwn(input, key) ? input[key] : [];
    if (!Array.isArray(list)) return invalid(`${key} must be a list`);
    form[key] = list.map((item, index) => {
      const path = `${key}[${index}]`;
      const value = key === 'energy_sources' ? source(item) : device(item);
      if (value instanceof type.errors) return invalid(`${path}: ${value.summary}`);
      const row: Record<string, unknown> = Object.assign({}, value);
      if (
        row['type'] === 'grid' &&
        !row['stat_energy_from'] &&
        !row['stat_energy_to'] &&
        !row['stat_rate'] &&
        !row['power_config']
      )
        return invalid(`${path} needs a grid meter or power sensor`);
      if (row['type'] === 'battery') {
        const total = !!row['stat_energy_from'] && !!row['stat_energy_to'];
        const charge = row['stat_energy_from_grid'] || row['stat_energy_from_solar'];
        const discharge = row['stat_energy_to_grid'] || row['stat_energy_to_home'];
        if (
          total
            ? charge || discharge
            : !charge || !discharge || row['stat_energy_from'] || row['stat_energy_to']
        )
          return invalid(`${path} needs paired totals or charge and discharge directions`);
      }
      const config = row['power_config'];
      if (isObject(config)) {
        const keys = Object.keys(config);
        const single = 'stat_rate' in config || 'stat_rate_inverted' in config;
        const pair = 'stat_rate_from' in config || 'stat_rate_to' in config;
        if (
          !keys.length ||
          (single && keys.length !== 1) ||
          (pair && (keys.length !== 2 || !config['stat_rate_from'] || !config['stat_rate_to']))
        )
          return invalid(`${path}.power_config needs one complete measurement method`);
        // HA derives the source rate from power_config, including generated sensor IDs.
        delete row['stat_rate'];
      }
      // HA fills absent price and grid meter fields with null.
      if (['grid', 'gas', 'water'].includes(String(row['type'])))
        for (const k of Object.keys(row)) if (row[k] === null) delete row[k];
      return row;
    });
  }
  return { form, unmanaged };
}

async function read({ session }: WriteEnv): Promise<LiveRead<Form, string[]>> {
  try {
    const { form, unmanaged } = normalize(await session.send('energy/get_prefs'), true);
    return { absent: false, form, hash: configHash(form), raw: unmanaged };
  } catch (error) {
    if (
      error instanceof HaCommandError &&
      error.haCode === 'not_found' &&
      error.message.endsWith(': No prefs')
    )
      return { absent: true };
    throw error;
  }
}

const keys = [
  'stat_consumption',
  'included_in_stat',
  'stat_cost',
  'stat_compensation',
  'stat_soc',
  'stat_rate',
  'stat_rate_inverted',
  'entity_capacity',
  'entity_energy_price',
  'entity_energy_price_export'
];
for (const direction of ['from', 'to', 'from_grid', 'from_solar', 'to_home', 'to_grid'])
  keys.push(`stat_rate_${direction}`, `stat_energy_${direction}`);
const rules = Object.fromEntries(
  keys.map((key) => [
    key,
    { kind: key.startsWith('entity_') ? 'entity' : 'statistic', accepts: () => true }
  ])
);
const energyReferences = (body: Record<string, unknown>) => referencesOf(body, rules);

const write: WriteMethods<Form, string[], Form, Record<string, unknown>> = {
  canCreate: true,
  checksReferences: true,
  canDelete: false,
  checkId(id) {
    if (id !== singleton.id) throw new UsageError('Energy takes no ID');
  },
  read,
  async prepare(_id, input) {
    const { form } = normalize(input);
    return { form, write: form, refs: energyReferences(form) };
  },
  async write({ session }, _id, desired) {
    if (!desired) throw new UsageError('Energy preferences cannot be deleted');
    await session.send('energy/save_prefs', desired.write);
    return {};
  }
};

export const energy = defineKind({
  name: 'energy',
  singleton,
  brief: 'no ID',
  get: {
    brief: 'Read built-in Energy dashboard preferences',
    idBrief: 'No ID',
    help: `Print { id: "preferences", hash, config } or --config for editable JSON. Extra HA section names appear in unmanaged. No preferences: not_found. Enable Energy in HA first. ${guidance} Export before editing and review hactl apply energy --file item.yaml --dry-run. Sync reserves energy.yaml at the workspace root.`,
    summary: ['id'],
    async list(env) {
      const live = await read(env);
      if (live.absent)
        throw new NotFoundError(
          'No Energy preferences',
          'Initialize with hactl apply energy --file energy.yaml'
        );
      return [
        {
          id: singleton.id,
          hash: live.hash,
          config: live.form,
          ...(live.raw.length ? { unmanaged: live.raw } : {})
        }
      ];
    }
  },
  write: {
    ...write,
    order: 12,
    exampleId: singleton.id,
    help: `${guidance} Check hactl context list. Apply and push check statistic IDs against Recorder metadata and price and capacity entities against HA. Missing references block writes unless --allow-unknown-refs is given; failed reads still abort. To add one consumer, append it to the exported device_consumption list, retaining every existing source and consumer. Review removals before saving. The minimal example below clears all other lists. Sync reserves energy.yaml at the workspace root.`,
    input: {
      type: 'file',
      example: 'device_consumption:\n  - stat_consumption: sensor.plug_energy'
    }
  },
  sync: {
    localReferences: energyReferences,
    async deployedReferences(env: GetEnv) {
      try {
        const live = await read(env);
        return live.absent ? [] : [{ id: singleton.id, refs: energyReferences(live.form) }];
      } catch (error) {
        if (error instanceof HaCommandError && error.haCode === 'unknown_command')
          return 'unsupported_integration' as const;
        throw error;
      }
    },
    folder: '.',
    inventory: async (env: WriteEnv) => ((await read(env)).absent ? [] : [{ id: singleton.id }]),
    order: 10,
    keep: true,
    representation: `${guidance} Edit the exported snapshot, keeping other consumers and sources. Back it up outside the workspace to restore later with apply.`
  }
});
