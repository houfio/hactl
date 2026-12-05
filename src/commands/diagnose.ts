import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import type { HactlContext } from '../context.ts';
import { printJson } from '../context.ts';
import {
  AdminRequiredError,
  HaCommandError,
  NotFoundError,
  UnauthorizedError,
  UsageError
} from '../errors.ts';
import { redactData } from '../redact.ts';
import {
  configEntries,
  deviceRegistry,
  entityRegistry,
  isUnhealthyEntry,
  relatedResult,
  repairIssues,
  states,
  toDevices,
  toEntities,
  toIntegrations,
  toRelated,
  toRepairs,
  type Device,
  type Entity,
  type Integration,
  type Repair
} from '../resources.ts';
import type { Secret } from '../secret.ts';
import { openHa, type HaSession } from '../ws.ts';
import { filterFlag, findById, idParameter, listFlags, parseResult } from './get/read.ts';
import { coreLogTail } from './logs.ts';

const defaultLimit = 25;
const errorLines = /\b(?:ERROR|WARNING)\b/;

interface DiagnoseFlags {
  readonly device?: string;
  readonly integration?: string;
  readonly limit?: number;
}

interface Bundle {
  readonly entity?: Entity;
  readonly device?: Device;
  readonly integration?: { readonly domain: string; readonly entries: readonly Integration[] };
  readonly repairs?: readonly Repair[];
  readonly related?: Readonly<Record<string, readonly string[]>>;
  readonly logs?: readonly string[];
}

interface InstanceBundle {
  readonly unhealthyIntegrations?: readonly Integration[];
  readonly unavailableEntities: readonly string[];
  readonly repairs?: readonly Repair[];
  readonly recentErrors?: readonly string[];
}

/** A sub-read HA refused or does not support: the section is omitted, not fatal. */
function refused(error: unknown): boolean {
  return (
    error instanceof UnauthorizedError ||
    error instanceof AdminRequiredError ||
    (error instanceof HaCommandError &&
      (error.haCode === 'unauthorized' ||
        error.haCode === 'not_found' ||
        error.haCode === 'unknown_command'))
  );
}

type Optional = <T>(name: string, read: () => Promise<T>) => Promise<T | undefined>;

async function relatedOf(
  session: HaSession,
  token: Secret,
  itemType: string,
  itemId: string
): Promise<Record<string, readonly string[]>> {
  const result = await session.send('search/related', {
    item_type: itemType,
    item_id: itemId
  });
  return toRelated(parseResult(relatedResult, result, 'search/related', token));
}

interface Target {
  readonly kind: 'entity' | 'device' | 'integration';
  readonly id: string;
}

async function diagnoseTarget(
  session: HaSession,
  token: Secret,
  target: Target,
  limit: number,
  optional: Optional
): Promise<Bundle> {
  let entity: Entity | undefined;
  let device: Device | undefined;
  let domains: readonly string[] = [];
  if (target.kind === 'entity') {
    const commands = [
      'get_states',
      'config/entity_registry/list',
      'config/device_registry/list'
    ] as const;
    const [current, registry, devices] = await Promise.all(
      commands.map((command) => session.send(command))
    );
    const deviceFile = parseResult(deviceRegistry, devices, commands[2], token);
    entity = findById(
      toEntities(
        parseResult(states, current, commands[0], token),
        parseResult(entityRegistry, registry, commands[1], token),
        deviceFile,
        { all: true }
      ),
      target.id,
      'entity'
    );
    const deviceId = entity.device;
    device =
      deviceId === undefined
        ? undefined
        : toDevices(deviceFile).find((item) => item.id === deviceId);
    domains = entity.integration === undefined ? [] : [entity.integration];
  } else if (target.kind === 'device') {
    const deviceFile = parseResult(
      deviceRegistry,
      await session.send('config/device_registry/list'),
      'config/device_registry/list',
      token
    );
    device = findById(toDevices(deviceFile), target.id, 'device');
    domains = device.integrations;
  } else {
    domains = [target.id];
  }
  const domain = domains[0];

  const entryFile = await optional('integrations', () => session.send('config_entries/get'));
  const entries =
    entryFile === undefined
      ? undefined
      : parseResult(configEntries, entryFile, 'config_entries/get', token);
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

  const issueFile = await optional('repairs', () => session.send('repairs/list_issues'));
  const repairs =
    issueFile === undefined
      ? undefined
      : toRepairs(parseResult(repairIssues, issueFile, 'repairs/list_issues', token)).filter(
          (issue) => domains.includes(issue.domain)
        );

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

  return {
    ...(entity === undefined ? {} : { entity }),
    ...(device === undefined ? {} : { device }),
    ...(integration === undefined ? {} : { integration }),
    ...(repairs === undefined ? {} : { repairs }),
    ...(related === undefined ? {} : { related }),
    ...(logs === undefined ? {} : { logs })
  };
}

async function diagnoseInstance(
  session: HaSession,
  token: Secret,
  limit: number,
  optional: Optional
): Promise<InstanceBundle> {
  const current = parseResult(states, await session.send('get_states'), 'get_states', token);
  const unavailableEntities = current
    .filter((state) => state.state === 'unavailable')
    .map((state) => state.entity_id)
    .sort()
    .slice(0, limit);

  const entryFile = await optional('integrations', () => session.send('config_entries/get'));
  const unhealthy =
    entryFile === undefined
      ? undefined
      : toIntegrations(
          parseResult(configEntries, entryFile, 'config_entries/get', token).filter(
            isUnhealthyEntry
          )
        ).slice(0, limit);

  const issueFile = await optional('repairs', () => session.send('repairs/list_issues'));
  const repairs =
    issueFile === undefined
      ? undefined
      : toRepairs(parseResult(repairIssues, issueFile, 'repairs/list_issues', token))
          .filter((issue) => issue.ignored !== true)
          .slice(0, limit);

  const recentErrors = await optional('logs', async () =>
    (await coreLogTail(session, undefined, token))
      .filter((line) => errorLines.test(line))
      .slice(-limit)
  );

  return {
    ...(unhealthy === undefined ? {} : { unhealthyIntegrations: unhealthy }),
    unavailableEntities,
    ...(repairs === undefined ? {} : { repairs }),
    ...(recentErrors === undefined ? {} : { recentErrors })
  };
}

export const diagnoseCommand = buildCommand<DiagnoseFlags, [string | undefined], HactlContext>({
  docs: {
    brief:
      'Print a read-only troubleshooting bundle for an entity, device, integration or the instance',
    fullDescription: `Print a read-only troubleshooting bundle for an entity, device, integration or the instance

One call collects what a failing entity, device or integration touches: the entity's state,
its device, the matching config entries, Repairs issues for the domain, related resources
(\`search/related\`) and the most recent Core log lines for the domain (up to --limit,
default 25). With no target it triages the whole instance: unhealthy integrations,
unavailable entities, Repairs issues and the most recent ERROR/WARNING log lines, each
capped by --limit.

Only reads: it changes nothing and needs no SSH. \`hactl check\` validates the YAML
configuration; \`hactl traces\` shows automation runs.

A sub-read the instance refuses (a non-admin token cannot read Core logs) or does not
support is omitted from the output and its name listed in "unavailable". Entity, device
and state reads always succeed or the command fails. <entity-id>, --device and
--integration are mutually exclusive; an unknown one is not_found.

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

  hactl diagnose sensor.kitchen_temp
  hactl diagnose --device 8f3c
  hactl diagnose --integration mqtt
  hactl diagnose`
  },
  parameters: {
    flags: {
      device: filterFlag('Diagnose this device', 'id'),
      integration: filterFlag('Diagnose this integration domain', 'domain'),
      limit: listFlags.limit
    },
    positional: { kind: 'tuple', parameters: [idParameter('Entity id to diagnose')] }
  },
  async func(flags, entityId) {
    const target: Target | undefined =
      entityId !== undefined
        ? { kind: 'entity', id: entityId }
        : flags.device !== undefined
          ? { kind: 'device', id: flags.device }
          : flags.integration !== undefined
            ? { kind: 'integration', id: flags.integration }
            : undefined;
    if (
      [entityId, flags.device, flags.integration].filter((chosen) => chosen !== undefined).length >
      1
    ) {
      throw new UsageError('choose only one of <entity-id>, --device or --integration');
    }
    const limit = flags.limit ?? defaultLimit;
    const active = await resolveActiveContext(this);
    const { token } = active;
    const unavailable = new Set<string>();
    const optional: Optional = async (name, read) => {
      try {
        return await read();
      } catch (error) {
        if (!refused(error)) {
          throw error;
        }
        unavailable.add(name);
        return undefined;
      }
    };
    const session = await openHa(this.connect, active);
    try {
      const bundle =
        target === undefined
          ? await diagnoseInstance(session, token, limit, optional)
          : await diagnoseTarget(session, token, target, limit, optional);
      printJson(
        this,
        redactData(
          unavailable.size === 0 ? bundle : { ...bundle, unavailable: [...unavailable].sort() },
          token
        )
      );
    } finally {
      session.close();
    }
  }
});
