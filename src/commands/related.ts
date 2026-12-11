import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../cli/context.ts';
import { printJson } from '../cli/context.ts';
import { NotFoundError, UsageError } from '../cli/errors.ts';
import { parseResult, withHa, type HaReader } from '../ha/http.ts';
import { relatedResult } from '../ha/schemas.ts';
import type { HaSession } from '../ha/websocket.ts';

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

function parseKind(input: string): Kind {
  if (!(kinds as readonly string[]).includes(input)) {
    throw new UsageError(`<kind> must be one of ${kinds.join(', ')}, not "${input}"`);
  }
  return input as Kind;
}

async function existing(read: HaReader, kind: Kind): Promise<Set<string>> {
  if (kind === 'entity' || (entityKinds as readonly string[]).includes(kind)) {
    const [current, registry] = await Promise.all([read('states'), read('entityRegistry')]);
    return new Set([
      ...current.map((state) => state.entity_id),
      ...registry.map((entry) => entry.entity_id)
    ]);
  }
  // `config_entries/get` is not admin-only, unlike `config_entries/get_single`.
  if (kind === 'integration') {
    return new Set((await read('configEntries')).map((entry) => entry.entry_id));
  }
  const registry = {
    device: ['deviceRegistry', 'id'],
    area: ['areaRegistry', 'area_id'],
    floor: ['floorRegistry', 'floor_id'],
    label: ['labelRegistry', 'label_id']
  } as const;
  const [name, key] = registry[kind as keyof typeof registry];
  return new Set(
    (await read(name)).map((entry) => (entry as Record<string, unknown>)[key] as string)
  );
}

export async function relatedOf(
  session: HaSession,
  itemType: Kind | 'config_entry',
  itemId: string
): Promise<Record<string, readonly string[]>> {
  const command = 'search/related';
  const result = await session.send(command, {
    item_type: itemType,
    item_id: itemId
  });
  return toRelated(parseResult(relatedResult, result, command));
}

const outputKind: Readonly<Record<string, string>> = {
  config_entry: 'integration',
  integration: 'domain'
};

/** Output kinds are input kinds, so config entry IDs are `integration` and HA's integration domains `domain`. */
export function renameKinds(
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

Asks Home Assistant which resources relate to <kind> <id> and prints one JSON
object mapping each kind to a sorted array of related IDs. Kinds with nothing
related are omitted. An item with no relations prints {}.
For automation, script and scene give an entity ID in that domain, such as
automation.evening_lights. For integration give a config entry ID from
\`hactl get integrations\`. In the output, "integration" lists config entry IDs
and "domain" lists integration domains such as "hue". An unsupported kind or a
mismatched domain fails usage_error. An unknown ID fails not_found.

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
    await withHa(this, async ({ session, read }) => {
      if (!(await existing(read, kind)).has(id)) {
        throw new NotFoundError(`${kind} "${id}" does not exist`);
      }
      const related = renameKinds(
        await relatedOf(session, kind === 'integration' ? 'config_entry' : kind, id)
      );
      printJson(
        this,
        Object.fromEntries(Object.entries(related).filter(([, ids]) => ids.length > 0))
      );
    });
  }
});

export function toRelated(result: typeof relatedResult.infer): Record<string, readonly string[]> {
  return Object.fromEntries(
    Object.entries(result)
      .map(([kind, ids]) => [kind, [...ids].sort()] as const)
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

/** `texts` holds HA's translations, which carry the names the registry mostly lacks. */
