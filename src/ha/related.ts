import { parseResult } from './http.ts';
import { relatedResult } from './schemas.ts';
import type { HaSession } from './websocket.ts';

export async function relatedOf(
  session: HaSession,
  itemType: string,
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

function toRelated(result: typeof relatedResult.infer): Record<string, readonly string[]> {
  return Object.fromEntries(
    Object.entries(result)
      .map(([kind, ids]) => [kind, [...ids].sort()] as const)
      .sort(([a], [b]) => a.localeCompare(b))
  );
}
