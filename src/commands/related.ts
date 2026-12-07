import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../context.ts';
import { printJson } from '../context.ts';
import { NotFoundError, UsageError } from '../errors.ts';
import { redactData } from '../redact.ts';
import {
  areaRegistry,
  configEntries,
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
import { parseResult, withHa } from './get/read.ts';

const entityKinds = ['automation', 'script', 'scene'] as const;
const kinds = [
  'entity',
  'device',
  'area',
  'floor',
  'label',
  'integration',
  ...entityKinds
] as const;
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
  // `config_entries/get` is not admin-only, unlike `config_entries/get_single`.
  if (kind === 'integration') {
    const command = 'config_entries/get';
    const result = await session.send(command);
    return new Set(
      parseResult(configEntries, result, command, token).map((entry) => entry.entry_id)
    );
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
  const result = await session.send(command, {
    item_type: itemType,
    item_id: itemId
  });
  return toRelated(parseResult(relatedResult, result, command, token));
}

const outputKind: Readonly<Record<string, string>> = {
  config_entry: 'integration',
  integration: 'domain'
};

/** Output kinds are input kinds, so config entry IDs are `integration` and HA's integration domains `domain`. */
function renameKinds(
  related: Record<string, readonly string[]>
): Record<string, readonly string[]> {
  return Object.fromEntries(
    Object.entries(related)
      .map(([kind, ids]) => [outputKind[kind] ?? kind, ids] as const)
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

export const relatedCommand = buildCommand<{}, [Kind, string], HactlContext>({
  docs: {
    brief: 'List resources related to a target',
    fullDescription: `List resources related to a target

Asks Home Assistant which resources relate to <kind> <id> and prints one JSON object
mapping each kind to a sorted array of its related IDs. Kinds with no related resources
are omitted, and an item with no relations prints {}. For automation, script and scene,
give an entity ID whose domain matches the kind, such as automation.evening_lights;
for integration, give a config entry ID from \`hactl get integrations\`.
In the output, "integration" lists config entry IDs and "domain" lists integration
domains such as "hue". An unsupported kind or mismatched domain fails with usage_error; an unknown ID fails
with not_found.

Only reads: it changes nothing and needs no SSH.

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

Replace the example IDs with ones from your instance.

  hactl related entity light.kitchen
  hactl related device 3b85b62854284a0891d755d769367098
  hactl related automation automation.evening_lights`
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief:
            'Resource kind: entity, device, area, floor, label, integration, automation, script or scene',
          placeholder: 'kind',
          parse: parseKind
        },
        { brief: 'Resource ID to inspect', placeholder: 'id', parse: String }
      ]
    }
  },
  async func(_flags, kind, id) {
    if ((entityKinds as readonly string[]).includes(kind) && !id.startsWith(`${kind}.`)) {
      throw new UsageError(`the ID for ${kind} must be an entity ID such as ${kind}.name`);
    }
    await withHa(this, async (session, token) => {
      if (!(await existing(session, kind, token)).has(id)) {
        throw new NotFoundError(`${kind} "${id}" does not exist`);
      }
      const related = renameKinds(
        await relatedOf(session, token, kind === 'integration' ? 'config_entry' : kind, id)
      );
      printJson(
        this,
        redactData(
          Object.fromEntries(Object.entries(related).filter(([, ids]) => ids.length > 0)),
          token
        )
      );
    });
  }
});
