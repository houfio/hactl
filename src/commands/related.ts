import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import type { HactlContext } from '../context.ts';
import { printJson } from '../context.ts';
import { NotFoundError, UsageError } from '../errors.ts';
import { redactData } from '../redact.ts';
import {
  areaRegistry,
  deviceRegistry,
  entityRegistry,
  floorRegistry,
  labelRegistry,
  relatedResult,
  states,
  toRelated
} from '../resources.ts';
import type { Secret } from '../secret.ts';
import type { HaSession } from '../ws.ts';
import { openHa } from '../ws.ts';
import { parseResult } from './get/read.ts';

const entityKinds = ['automation', 'script', 'scene'] as const;
const kinds = ['entity', 'device', 'area', 'floor', 'label', ...entityKinds] as const;
type Kind = (typeof kinds)[number];

const registryCommand = {
  device: 'config/device_registry/list',
  area: 'config/area_registry/list',
  floor: 'config/floor_registry/list',
  label: 'config/label_registry/list'
} as const;

function parseKind(input: string): Kind {
  if (!(kinds as readonly string[]).includes(input)) {
    throw new UsageError(`<kind> must be one of ${kinds.join(', ')}, not "${input}"`);
  }
  return input as Kind;
}

async function existing(session: HaSession, kind: Kind, token: Secret): Promise<Set<string>> {
  if (kind === 'entity' || (entityKinds as readonly string[]).includes(kind)) {
    const [current, registry] = await Promise.all([
      session.send('get_states'),
      session.send('config/entity_registry/list')
    ]);
    return new Set([
      ...parseResult(states, current, 'get_states', token).map((state) => state.entity_id),
      ...parseResult(entityRegistry, registry, 'config/entity_registry/list', token).map(
        (entry) => entry.entity_id
      )
    ]);
  }
  const command = registryCommand[kind as keyof typeof registryCommand];
  const result = await session.send(command);
  let ids: string[];
  if (kind === 'device') {
    ids = parseResult(deviceRegistry, result, command, token).map((device) => device.id);
  } else if (kind === 'area') {
    ids = parseResult(areaRegistry, result, command, token).map((area) => area.area_id);
  } else if (kind === 'floor') {
    ids = parseResult(floorRegistry, result, command, token).map((floor) => floor.floor_id);
  } else {
    ids = parseResult(labelRegistry, result, command, token).map((label) => label.label_id);
  }
  return new Set(ids);
}

export async function relatedOf(
  session: HaSession,
  token: Secret,
  itemType: Kind | 'config_entry',
  itemId: string
): Promise<Record<string, readonly string[]>> {
  const command = 'search/related';
  const result = await session.send(command, { item_type: itemType, item_id: itemId });
  return toRelated(parseResult(relatedResult, result, command, token));
}

export const relatedCommand = buildCommand<{}, [Kind, string], HactlContext>({
  docs: {
    brief:
      'List the resources related to an entity, device, area, floor, label, automation, script or scene',
    fullDescription: `List the resources related to an entity, device, area, floor, label, automation, script or scene

Asks Home Assistant which resources relate to <kind> <id> and prints one JSON object
mapping each kind to a sorted array of its related ids; kinds without related resources
are omitted, and an item with no relations prints {}. automation, script and scene take
an entity id like automation.evening_lights; the id's domain must match the kind. An
unsupported kind fails with usage_error, an unknown id with not_found.

Only reads: it changes nothing and needs no SSH.

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

  hactl related entity light.kitchen
  hactl related device 8f3c
  hactl related automation automation.evening_lights`
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'entity, device, area, floor, label, automation, script or scene',
          placeholder: 'kind',
          parse: parseKind
        },
        { brief: 'The resource id to inspect', placeholder: 'id', parse: String }
      ]
    }
  },
  async func(_flags, kind, id) {
    if ((entityKinds as readonly string[]).includes(kind) && !id.startsWith(`${kind}.`)) {
      throw new UsageError(`the id of a ${kind} is an entity id like ${kind}.name`);
    }
    const active = await resolveActiveContext(this);
    const { token } = active;
    const session = await openHa(this.connect, active);
    try {
      if (!(await existing(session, kind, token)).has(id)) {
        throw new NotFoundError(`${kind} "${id}" does not exist`);
      }
      const related = await relatedOf(session, token, kind, id);
      printJson(
        this,
        redactData(
          Object.fromEntries(Object.entries(related).filter(([, ids]) => ids.length > 0)),
          token
        )
      );
    } finally {
      session.close();
    }
  }
});
