import { UsageError } from '../core/errors.ts';
import { filterFlag, filterSearch, searchFlag, type ListFlags } from '../core/list.ts';
import { byId, compact } from '../core/util.ts';
import { statisticMetadata } from '../ha/statistics.ts';
import type { HaSession } from '../ha/websocket.ts';
import { defineKind, type HaEnv } from './kind.ts';

const means = ['none', 'arithmetic', 'circular'] as const;

export async function statistics(session: HaSession, ids?: readonly string[]) {
  return (await statisticMetadata(session, ids)).map((row) =>
    compact({
      id: row.statistic_id,
      name: row.name ?? undefined,
      source: row.source,
      unit: row.display_unit_of_measurement ?? row.statistics_unit_of_measurement ?? undefined,
      storedUnit: row.statistics_unit_of_measurement ?? undefined,
      unitClass: row.unit_class ?? undefined,
      mean: means[row.mean_type],
      sum: row.has_sum
    })
  );
}

interface StatisticFlags extends ListFlags {
  readonly source?: string;
  readonly unit?: string;
  readonly search?: string;
}

type Statistic = Awaited<ReturnType<typeof statistics>>[number];
const searchItem = ({ id, name, source, unit }: Statistic) => ({ id, name, texts: [source, unit] });

export const statistic = defineKind({
  name: 'statistic',
  reference: {
    keys: [],
    ids: async ({ session }: HaEnv) =>
      new Set((await statisticMetadata(session)).map((row) => row.statistic_id))
  },
  explicitSearch: true,
  search: async ({ session }: HaEnv) => (await statistics(session)).map(searchItem),
  get: {
    brief: 'List Recorder statistics or inspect one series',
    idBrief: 'Statistic ID, including external IDs without an entity',
    examples: [
      'hactl get statistic --search solar',
      'hactl get statistic --unit kWh --count',
      'hactl get statistic meter:import'
    ],
    help: `Requires Recorder. Lists metadata sorted by id, not samples. Each result has id, source, optional name and unit, mean (none, arithmetic or circular) and sum (whether totals are supported). One ID adds storedUnit and unitClass when known. Unknown IDs fail not_found.

The unit is HA's display unit, otherwise its stored unit. Filters combine before --limit or --count. Use hactl history <id> --period day --since 30d for samples, even for external or retired IDs. Check coverage with hactl history <id> --summary. Find deployed consumers with hactl related statistic <id> --references; use --workspace instead for local files including Energy preferences. Statistic cards and graphs using an entity ID appear under both lookups even if only the Recorder series remains.`,
    flags: {
      source: filterFlag('Exact statistic source', 'source'),
      unit: filterFlag('Exact output unit', 'unit'),
      search: searchFlag('statistic ID, name, source and unit')
    },
    check(flags: StatisticFlags, id) {
      if (
        id !== undefined &&
        [flags.source, flags.unit, flags.search].some((value) => value !== undefined)
      )
        throw new UsageError('--source, --unit and --search apply to a list, not to an ID');
    },
    async list({ session }: HaEnv, flags: StatisticFlags, id) {
      const items = await statistics(session, id === undefined ? undefined : [id]);
      return filterSearch(
        items.filter(
          (item) =>
            (flags.source === undefined || flags.source === item.source) &&
            (flags.unit === undefined || flags.unit === item.unit)
        ),
        flags.search,
        searchItem
      ).sort(byId);
    },
    summary: ['id', 'name', 'source', 'unit', 'mean', 'sum']
  }
});
