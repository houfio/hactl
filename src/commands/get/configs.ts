import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../../active.ts';
import { configHash, entityConfigId, fetchConfig, type ConfigKind } from '../../config-store.ts';
import { printJson, type HactlContext } from '../../context.ts';
import { NotFoundError } from '../../errors.ts';
import { redactData } from '../../redact.ts';
import { compact, states as stateList } from '../../resources.ts';
import { openHa } from '../../ws.ts';
import { checkListFlags, idParameter, listFlags, parseResult, type ListFlags } from './read.ts';

interface ConfigResource {
  readonly kind: ConfigKind;
  readonly plural: string;
  /** Extra help lines for this kind's follow-up commands. */
  readonly followUp: string;
}

/** `task` on each item, at most `limit` in flight. */
async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < items.length; index = next++) {
      // eslint-disable-next-line no-await-in-loop -- Sequential within a worker; the cap comes from worker count.
      results[index] = await task(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

const resources: Record<'automations' | 'scripts' | 'scenes', ConfigResource> = {
  automations: {
    kind: 'automation',
    plural: 'automations',
    followUp:
      'Pass the returned "entity" — not the config "id" — to `hactl related automation <entity>`\n' +
      'or `hactl traces <entity>`.'
  },
  scripts: {
    kind: 'script',
    plural: 'scripts',
    followUp:
      'Pass the returned "entity" — not the config "id" — to `hactl related script <entity>`\n' +
      'or `hactl traces <entity>`.'
  },
  scenes: {
    kind: 'scene',
    plural: 'scenes',
    followUp:
      'Pass the returned "entity" — not the config "id" — to `hactl related scene <entity>`.'
  }
};

function configResourceCommand(resource: ConfigResource) {
  const { kind, plural } = resource;
  return buildCommand<ListFlags, [string | undefined], HactlContext>({
    docs: {
      brief: `List ${plural}, or show one's full config`,
      fullDescription: `List ${plural}, or show one's full config

Without an ID, prints a JSON array of ${plural} on the active context sorted by "entity":
{ "id", "entity", "name", "state", "lastTriggered", "hash" } with absent fields omitted.
"id" is the editor config ID, "entity" the domain-qualified HA entity ID, "hash" the
SHA-256 of the stored config's canonical JSON (recursively sorted keys) — pass it to
\`hactl apply ${kind} <id> --if-hash\` for optimistic concurrency. Entities whose config
is defined in YAML rather than the editor appear without "hash"; an entity with no
config id appears without "id" too. --limit caps the list; --count prints {"count": n}.
Neither can be used with an ID, and they cannot be combined.

With a config ID, prints { "id", "entity", "hash", "config" }: the ${kind}'s full
stored configuration, redacted. An id with no editor-managed config fails not_found —
that includes YAML-defined ${plural}, which \`hactl check\` validates and \`hactl apply\`
cannot update.

${resource.followUp}

Credentials are printed as REDACTED, including states of password helpers; a secret
without a recognizable name or shape cannot be caught.

Replace the example IDs with ones from your instance.

  hactl get ${plural}
  hactl get ${plural} --limit 5
  hactl get ${plural} evening_lights`
    },
    parameters: {
      flags: { ...listFlags },
      positional: { kind: 'tuple', parameters: [idParameter(`${kind} config ID`)] }
    },
    async func(this: HactlContext, flags, id) {
      checkListFlags(flags, id);
      const active = await resolveActiveContext(this);
      const { token } = active;
      const session = await openHa(this.connect, active);
      try {
        const current = parseResult(
          stateList,
          await session.send('get_states'),
          'get_states',
          token
        );
        const entities = current.filter((state) => state.entity_id.startsWith(`${kind}.`));
        const text = (value: unknown): string | undefined =>
          typeof value === 'string' && value !== '' ? value : undefined;
        if (id !== undefined) {
          const config = await fetchConfig(this.fetch, active, kind, id);
          if (config === null) {
            throw new NotFoundError(
              `${kind} "${id}" does not exist`,
              'Only editor-managed configs are stored here; YAML-defined ones are not.'
            );
          }
          const entity = entities.find(
            (state) => entityConfigId(kind, state.entity_id, state.attributes) === id
          );
          printJson(
            this,
            redactData(
              compact({
                id,
                entity: entity?.entity_id,
                hash: configHash(config),
                config
              }),
              token
            )
          );
          return;
        }
        const items = entities
          .map((state) =>
            compact({
              id: entityConfigId(kind, state.entity_id, state.attributes),
              entity: state.entity_id,
              name: text(state.attributes['friendly_name']),
              state: state.state,
              lastTriggered: text(state.attributes['last_triggered'])
            })
          )
          .sort((a, b) => a.entity.localeCompare(b.entity));
        if (flags.count === true) {
          printJson(this, { count: items.length });
          return;
        }
        const listed = flags.limit === undefined ? items : items.slice(0, flags.limit);
        const summaries = await mapWithLimit(listed, 8, async (item) => {
          const config =
            item.id === undefined ? null : await fetchConfig(this.fetch, active, kind, item.id);
          return Object.assign(item, config === null ? {} : { hash: configHash(config) });
        });
        printJson(this, redactData(summaries, token));
      } finally {
        session.close();
      }
    }
  });
}

export const configRoutes = {
  automations: configResourceCommand(resources.automations),
  scripts: configResourceCommand(resources.scripts),
  scenes: configResourceCommand(resources.scenes)
};
