import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import type { HactlContext } from '../context.ts';
import { printJson } from '../context.ts';
import { NotFoundError, UsageError } from '../errors.ts';
import { getJson, parseResult, withHa, type Ha } from '../ha.ts';
import { redactData } from '../redact.ts';
import {
  compact,
  toDevices,
  toEntities,
  toIntegrations,
  toRepairs,
  type configEntries,
  type diagnosticsList,
  type Device,
  type Entity,
  type Integration,
  type Repair
} from '../resources.ts';
import { filterFlag, findById, idParameter, listFlags, optionalRead } from './get/read.ts';
import { coreLogTail } from './logs.ts';
import { relatedOf } from './related.ts';

const defaultLimit = 25;

interface DiagnoseFlags {
  readonly device?: string;
  readonly integration?: string;
  readonly diagnostics?: boolean;
  readonly limit?: number;
}

interface EntryDiagnostics {
  readonly entry: string;
  readonly domain: string;
  readonly data: unknown;
  readonly issues?: unknown;
}

interface Bundle {
  readonly entity?: Entity;
  readonly device?: Device;
  readonly integration?: { readonly domain: string; readonly entries: readonly Integration[] };
  readonly repairs?: readonly Repair[];
  readonly related?: Readonly<Record<string, readonly string[]>>;
  readonly logs?: readonly string[];
  readonly diagnostics?: readonly EntryDiagnostics[];
}

const diagnosticsDownload = type({ data: 'unknown', 'issues?': 'unknown' });

type Optional = <T>(name: string, read: () => Promise<T>) => Promise<T | undefined>;

interface Target {
  readonly kind: 'entity' | 'device' | 'integration';
  readonly id: string;
}

type ConfigEntries = typeof configEntries.infer;

/** The config entries of `target` whose diagnostics HA offers, per `diagnostics/list`. */
function diagnosticsWanted(
  target: Target,
  entries: ConfigEntries | undefined,
  deviceEntries: readonly string[] | undefined,
  offered: typeof diagnosticsList.infer
): { entry: string; domain: string; device?: string }[] {
  const supports = new Map(offered.map((item) => [item.domain, item.handlers]));
  if (target.kind === 'integration') {
    return (entries ?? [])
      .filter(
        (entry) => entry.domain === target.id && supports.get(entry.domain)?.config_entry === true
      )
      .map((entry) => ({ entry: entry.entry_id, domain: entry.domain }));
  }
  const domainOf = new Map((entries ?? []).map((entry) => [entry.entry_id, entry.domain]));
  const wanted: { entry: string; domain: string; device?: string }[] = [];
  for (const entry of deviceEntries ?? []) {
    const domain = domainOf.get(entry);
    if (domain !== undefined && supports.get(domain)?.device === true) {
      wanted.push({ entry, domain, device: target.id });
    }
  }
  return wanted;
}

async function collectDiagnostics(
  { active, read, token }: Ha,
  fetchFn: typeof fetch,
  target: Target,
  entries: ConfigEntries | undefined,
  deviceEntries: readonly string[] | undefined,
  optional: Optional,
  unavailable: Set<string>
): Promise<EntryDiagnostics[]> {
  const offered = await read('diagnostics');
  const items = await Promise.all(
    diagnosticsWanted(target, entries, deviceEntries, offered).map(async (want) => {
      const path =
        `/api/diagnostics/config_entry/${want.entry}` +
        (want.device === undefined ? '' : `/device/${want.device}`);
      const payload = await optional('diagnostics', () =>
        getJson(fetchFn, active, path, { onNotFound: () => null })
      );
      if (payload === undefined || payload === null) {
        unavailable.add('diagnostics');
        return undefined;
      }
      const { data, issues } = parseResult(diagnosticsDownload, payload, `GET ${path}`, token);
      return compact({ entry: want.entry, domain: want.domain, data, issues });
    })
  );
  return items
    .filter((item): item is EntryDiagnostics => item !== undefined)
    .sort((a, b) => a.entry.localeCompare(b.entry));
}

async function diagnoseTarget(
  { session, token, read, active }: Ha,
  fetchFn: typeof fetch,
  target: Target,
  limit: number,
  wantDiagnostics: boolean,
  unavailable: Set<string>
): Promise<Bundle> {
  const optional: Optional = (name, run) => optionalRead(unavailable, name, run);
  let entity: Entity | undefined;
  let device: Device | undefined;
  let deviceEntries: readonly string[] | undefined;
  let domains: readonly string[] = [];
  if (target.kind === 'entity') {
    const [current, registry, devices] = await Promise.all([
      read('states'),
      read('entityRegistry'),
      read('deviceRegistry')
    ]);
    entity = findById(toEntities(current, registry, devices, { all: true }), target.id, 'entity');
    const deviceId = entity.device;
    device =
      deviceId === undefined ? undefined : toDevices(devices).find((item) => item.id === deviceId);
    domains = entity.integration === undefined ? [] : [entity.integration];
  } else if (target.kind === 'device') {
    const registry = await read('deviceRegistry');
    const found = findById(toDevices(registry), target.id, 'device');
    device = found;
    deviceEntries = registry.find((item) => item.id === found.id)?.config_entries;
    domains = found.integrations;
  } else {
    domains = [target.id];
  }
  const domain = domains[0];

  const entries = await optional('integrations', () => read('configEntries'));
  let integration: Bundle['integration'];
  if (entries !== undefined) {
    if (target.kind === 'integration') {
      const own = entries.filter((entry) => entry.domain === target.id);
      if (own.length === 0) {
        throw new NotFoundError(`integration "${target.id}" does not exist`);
      }
    }
    const linked = entries.filter((entry) => domains.includes(entry.domain));
    integration = domain === undefined ? undefined : { domain, entries: toIntegrations(linked) };
  }

  const issueFile = await optional('repairs', () => read('repairIssues'));
  const repairs =
    issueFile === undefined
      ? undefined
      : toRepairs(issueFile).filter((issue) => domains.includes(issue.domain));

  const related = await optional('related', async () => {
    if (entity !== undefined) {
      return relatedOf(session, token, 'entity', entity.id);
    }
    if (device !== undefined) {
      return relatedOf(session, token, 'device', device.id);
    }
    const perEntry = await Promise.all(
      (integration?.entries ?? []).map((entry) =>
        relatedOf(session, token, 'config_entry', entry.id)
      )
    );
    const merged = new Map<string, Set<string>>();
    for (const each of perEntry) {
      for (const [kind, ids] of Object.entries(each)) {
        const bucket = merged.get(kind) ?? new Set<string>();
        ids.forEach((id) => bucket.add(id));
        merged.set(kind, bucket);
      }
    }
    return Object.fromEntries(
      [...merged.entries()]
        .map(([kind, ids]) => [kind, [...ids].sort()] as const)
        .sort(([a], [b]) => a.localeCompare(b))
    );
  });

  const logs =
    domain === undefined
      ? undefined
      : await optional('logs', async () =>
          (await coreLogTail(session, domain, token)).slice(-limit)
        );

  const diagnostics =
    !wantDiagnostics || target.kind === 'entity'
      ? undefined
      : await optional('diagnostics', () =>
          collectDiagnostics(
            { session, token, read, active },
            fetchFn,
            target,
            entries,
            deviceEntries,
            optional,
            unavailable
          )
        );
  if (diagnostics !== undefined && diagnostics.length === 0) {
    unavailable.add('diagnostics');
  }

  return {
    ...(entity === undefined ? {} : { entity }),
    ...(device === undefined ? {} : { device }),
    ...(integration === undefined ? {} : { integration }),
    ...(repairs === undefined ? {} : { repairs }),
    ...(related === undefined ? {} : { related }),
    ...(logs === undefined ? {} : { logs }),
    ...(diagnostics === undefined || diagnostics.length === 0 ? {} : { diagnostics })
  };
}

export const diagnoseCommand = buildCommand<DiagnoseFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'Collect troubleshooting details for one entity, device or integration',
    fullDescription: `Collect troubleshooting details for one entity, device or integration

Prints one JSON object. <id> (an entity ID), --device and --integration are
mutually exclusive and exactly one is required. Without a target it fails
usage_error and points to \`hactl overview\`. Find IDs with \`hactl get\`.

The bundle can include "entity", "device", "integration" (domain and matching
config entries), "repairs" (matching issues, ignored ones included), "related"
(resource IDs by kind), "logs" (recent Core lines for the first matching
domain, needing an admin token) and, with --diagnostics, "diagnostics". --limit
caps only "logs". An unknown entity or device fails not_found, as does an
integration domain with no matching entries if entries could be read.

--diagnostics adds, for an --integration target, each matching config entry's
diagnostics and, for a --device target, the device's diagnostics from each of
its config entries that offers them: "diagnostics": [{ "entry", "domain",
"data", "issues"? }] keeps Home Assistant's data and issues and drops its
system information, custom component list, manifest and setup times. It needs
an admin token and can make the output large. It applies only to --device and
--integration; an entity target fails usage_error.

If an optional read is denied (Core logs and diagnostics need an admin token)
or Home Assistant reports it missing or unsupported, its output is omitted and
"unavailable" lists the skipped reads: "diagnostics", "integrations",
"repairs", "related" or "logs". Other errors fail the command. Use
\`hactl check\` to validate YAML, \`hactl related\` to see what refers to a
resource, \`hactl traces\` for stored runs.

Recognizable secrets print as REDACTED. Others may not.

  hactl diagnose sensor.kitchen_temp
  hactl diagnose --device 3b85b62854284a0891d755d769367098
  hactl diagnose --integration zha --diagnostics`
  },
  parameters: {
    flags: {
      device: filterFlag('Device ID to diagnose', 'id'),
      integration: filterFlag('Integration domain to diagnose, e.g. mqtt', 'domain'),
      diagnostics: {
        kind: 'boolean',
        optional: true,
        brief: 'Add config entry diagnostics (needs an admin token; can be large)'
      },
      limit: {
        ...listFlags.limit,
        brief: `Cap log lines (positive whole number, default ${defaultLimit})`
      }
    },
    positional: { kind: 'tuple', parameters: [idParameter('Entity ID to diagnose')] }
  },
  async func(flags, entityId) {
    const targets: Target[] = [
      ...(entityId === undefined ? [] : [{ kind: 'entity' as const, id: entityId }]),
      ...(flags.device === undefined ? [] : [{ kind: 'device' as const, id: flags.device }]),
      ...(flags.integration === undefined
        ? []
        : [{ kind: 'integration' as const, id: flags.integration }])
    ];
    if (targets.length > 1) {
      throw new UsageError('pass only one of an entity ID, --device or --integration');
    }
    const target = targets[0];
    if (target === undefined) {
      throw new UsageError(
        'diagnose needs a target: an entity ID, --device or --integration',
        'Use `hactl overview` for instance health.'
      );
    }
    if (flags.diagnostics === true && target.kind === 'entity') {
      throw new UsageError(
        '--diagnostics applies to --device and --integration, not to an entity ID',
        'Diagnose its device instead: `hactl diagnose --device <id> --diagnostics`.'
      );
    }
    const limit = flags.limit ?? defaultLimit;
    const unavailable = new Set<string>();
    await withHa(this, async (ha) => {
      const bundle = await diagnoseTarget(
        ha,
        this.fetch,
        target,
        limit,
        flags.diagnostics === true,
        unavailable
      );
      printJson(
        this,
        redactData(
          unavailable.size === 0 ? bundle : { ...bundle, unavailable: [...unavailable].sort() },
          ha.token
        )
      );
    });
  }
});
