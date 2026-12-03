import { isDeepStrictEqual } from 'node:util';
import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import { HaCommandError, HaError, NotFoundError, UsageError } from '../errors.ts';
import type { Schema } from '../json-file.ts';
import { redactData, redactState } from '../redact.ts';
import {
  areaRegistry,
  deviceRegistry,
  entityRegistry,
  floorRegistry,
  labelRegistry,
  states as stateList
} from '../resources.ts';
import { openHa, type HaSession } from '../ws.ts';
import { parseResult } from './get/read.ts';

const defaultWaitSeconds = 2;
// A longer delay would overflow the timer and fire at once.
const maxDelayMs = 2 ** 31 - 1;
const targetKeys = ['entity_id', 'area_id', 'device_id', 'floor_id', 'label_id'] as const;

const callResult = type({ context: { id: 'string' } });
const responseResult = type({ response: 'unknown' });
const extractResult = type({ referenced_entities: 'string[]' });
const memberStates = type({ entity_id: 'string', attributes: 'Record<string, unknown>' }).array();
const entityState = type({ state: 'string', 'attributes?': 'Record<string, unknown>' });
const nullableState = entityState.or('null');
const stateChange = type({
  data: {
    entity_id: 'string',
    'old_state?': nullableState,
    new_state: nullableState
  },
  context: { id: 'string' }
});

type Attributes = Readonly<Record<string, unknown>>;

interface Change {
  readonly id: string;
  readonly state: string;
  readonly attributes?: unknown;
}

export interface ServiceId {
  readonly domain: string;
  readonly service: string;
}

export function parseServiceId(input: string): ServiceId {
  const [, domain, service] = /^([a-z0-9_]+)\.([a-z0-9_]+)$/.exec(input) ?? [];
  if (domain === undefined || service === undefined) {
    throw new UsageError(`"${input}" is not a service id like \`light.turn_on\``);
  }
  return { domain, service };
}

export function parseData(input: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(input);
  } catch {
    data = undefined;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new UsageError('--data must be a JSON object');
  }
  return data as Record<string, unknown>;
}

export function parseWait(input: string): number {
  const seconds = Number(input);
  if (input.trim() === '' || !Number.isFinite(seconds) || seconds < 0) {
    throw new UsageError('--wait must be a number of seconds, 0 or more');
  }
  return seconds;
}

interface CallFlags {
  readonly entity?: readonly string[];
  readonly area?: readonly string[];
  readonly device?: readonly string[];
  readonly floor?: readonly string[];
  readonly label?: readonly string[];
  readonly data?: Record<string, unknown>;
  readonly response?: boolean;
  readonly wait?: number;
}

export function buildServiceData(flags: CallFlags): Record<string, unknown> {
  // HA takes `all` only as a plain string, never in a list.
  const entity = flags.entity?.length === 1 && flags.entity[0] === 'all' ? 'all' : flags.entity;
  const targets = {
    entity_id: entity,
    area_id: flags.area,
    device_id: flags.device,
    floor_id: flags.floor,
    label_id: flags.label
  };
  return {
    ...flags.data,
    ...Object.fromEntries(Object.entries(targets).filter(([, ids]) => ids !== undefined))
  };
}

const strings = (value: unknown): string[] =>
  [value].flat().filter((item): item is string => typeof item === 'string');

/** Fails on a target flag HA would silently ignore. Ids in --data are not checked. */
async function checkTargets(session: HaSession, flags: CallFlags): Promise<void> {
  const check = (kind: string, wanted: readonly string[], known: readonly string[]) => {
    const missing = wanted.find((id) => !known.includes(id));
    if (missing !== undefined) {
      throw new NotFoundError(`${kind} "${missing}" does not exist`);
    }
  };
  const list = async <T>(schema: Schema<T>, command: string) =>
    parseResult(schema, await session.send(command), command);

  const entities = (flags.entity ?? []).filter((id) => id !== 'all' && id !== 'none');
  if (entities.length > 0) {
    const current = (await list(stateList, 'get_states')).map((state) => state.entity_id);
    if (!entities.every((id) => current.includes(id))) {
      // Disabled entities have a registry entry but no state.
      const registry = await list(entityRegistry, 'config/entity_registry/list');
      check('entity', entities, [...current, ...registry.map((entry) => entry.entity_id)]);
    }
  }
  if (flags.area !== undefined) {
    const areas = await list(areaRegistry, 'config/area_registry/list');
    check(
      'area',
      flags.area,
      areas.map((area) => area.area_id)
    );
  }
  if (flags.device !== undefined) {
    const devices = await list(deviceRegistry, 'config/device_registry/list');
    check(
      'device',
      flags.device,
      devices.map((device) => device.id)
    );
  }
  if (flags.floor !== undefined) {
    const floors = await list(floorRegistry, 'config/floor_registry/list');
    check(
      'floor',
      flags.floor,
      floors.map((floor) => floor.floor_id)
    );
  }
  if (flags.label !== undefined) {
    const labels = await list(labelRegistry, 'config/label_registry/list');
    check(
      'label',
      flags.label,
      labels.map((label) => label.label_id)
    );
  }
}

/** Attributes that differ; one that was removed is `null`. */
function changedAttributes(before: Attributes, after: Attributes): Attributes {
  return Object.fromEntries(
    [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((key) => !isDeepStrictEqual(before[key], after[key]))
      .map((key) => [key, after[key] ?? null])
  );
}

/** The entities whose changes count even without the call's context, which HA drops after 5 seconds. */
async function targetedEntities(
  session: HaSession,
  domain: string,
  data: Readonly<Record<string, unknown>>
): Promise<Set<string>> {
  const named = strings(data['entity_id']);
  const everything = named.includes('all');
  const ids = named.filter((id) => id !== 'all' && id !== 'none');
  const target = Object.fromEntries(
    targetKeys
      .map((key) => [key, key === 'entity_id' ? ids : strings(data[key])] as const)
      .filter(([, values]) => values.length > 0)
  );
  if (Object.keys(target).length === 0 && !everything) {
    return new Set();
  }
  const [extracted, states] = await Promise.all([
    Object.keys(target).length === 0
      ? { referenced_entities: [] }
      : session.send('extract_from_target', { target }),
    session.send('get_states')
  ]);
  const members = new Map(
    parseResult(memberStates, states, 'get_states').map((state) => [
      state.entity_id,
      strings(state.attributes['entity_id'])
    ])
  );
  const inDomain = (id: string) => domain === 'homeassistant' || id.startsWith(`${domain}.`);
  const targeted = new Set([
    ...ids,
    ...parseResult(extractResult, extracted, 'extract_from_target').referenced_entities.filter(
      inDomain
    ),
    ...(everything ? [...members.keys()].filter(inDomain) : [])
  ]);
  // A set visits what is added while iterating, and adds nothing twice, so nesting and cycles end.
  for (const id of targeted) {
    members.get(id)?.forEach((member) => targeted.add(member));
  }
  return targeted;
}

/** Calls the service and resolves with the changes seen until `seconds` after HA's reply. */
async function callAndWatch(
  session: HaSession,
  { domain, service }: ServiceId,
  data: Readonly<Record<string, unknown>>,
  seconds: number
): Promise<Change[]> {
  const targeted =
    seconds === 0
      ? new Set(strings(data['entity_id']))
      : await targetedEntities(session, domain, data);
  const events: (typeof stateChange.infer)[] = [];
  await session.subscribe('state_changed', (event) => {
    const change = stateChange(event);
    if (!(change instanceof type.errors)) {
      events.push(change);
    }
  });
  const reply = await session.send('call_service', { domain, service, service_data: data });
  const { context } = parseResult(callResult, reply, 'call_service');
  if (seconds > 0) {
    await session.wait(Math.min(seconds * 1000, maxDelayMs));
  }
  const changed = new Map<string, { before: Attributes; after: typeof entityState.infer }>();
  for (const event of events) {
    const { entity_id: id, old_state: old, new_state: state } = event.data;
    if (state !== null && (event.context.id === context.id || targeted.has(id))) {
      const before = changed.get(id)?.before ?? old?.attributes ?? {};
      changed.set(id, { before, after: state });
    }
  }
  return [...changed]
    .map(([id, { before, after }]): Change => {
      const attributes = changedAttributes(before, after.attributes ?? {});
      const summary = { id, state: redactState(id, after.state, after.attributes) };
      return Object.keys(attributes).length === 0
        ? summary
        : Object.assign(summary, { attributes });
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function callForResponse(
  session: HaSession,
  { domain, service }: ServiceId,
  data: Readonly<Record<string, unknown>>
): Promise<unknown> {
  const reply = await session.send('call_service', {
    domain,
    service,
    service_data: data,
    return_response: true
  });
  return parseResult(responseResult, reply, 'call_service').response;
}

function explain({ domain, service }: ServiceId, error: unknown): unknown {
  if (!(error instanceof HaCommandError)) {
    return error;
  }
  const id = `${domain}.${service}`;
  if (error.translationKey === 'service_not_found') {
    return new NotFoundError(`service "${id}" does not exist`);
  }
  if (error.translationKey === 'service_lacks_response_request') {
    return new HaError(error.message, 'Add `--response`.');
  }
  if (error.haCode === 'invalid_format') {
    return new HaError(error.message, `See \`hactl get services ${id}\` for its fields.`);
  }
  return error;
}

const targetFlag = (kind: string) =>
  ({
    kind: 'parsed',
    parse: String,
    variadic: true,
    optional: true,
    brief: `Target ${kind} id, as \`hactl get\` prints it; repeatable`,
    placeholder: 'id'
  }) as const;

export const callCommand = buildCommand<CallFlags, [ServiceId], HactlContext>({
  docs: {
    brief: 'Call a service and print the states it changed',
    fullDescription: `Call a service and print the states it changed

Calls <domain>.<service> on the active context. It never asks for confirmation.
List services with \`hactl get services\`, and a service's fields with
\`hactl get services <id>\`.

Targets: --entity, --area, --device, --floor and --label are repeatable and replace the same
key in --data. A target flag naming something that does not exist fails with not_found and
nothing is called. Ids in --data are not checked: Home Assistant ignores unknown ones. A lone --entity all targets every entity of
the service's domain: \`light.turn_off --entity all\` turns off every light. The
homeassistant.turn_on, turn_off and toggle services reject all.

Output: [{"id", "state", "attributes"}] of what changed, "attributes" holding only the
changed ones (null when removed) and left out when none did. Changes are collected for --wait seconds after Home
Assistant replies. The whole time is always waited; there is no maximum.
[] means no change was seen in time, not that nothing changed.
A change counts when Home Assistant attributes it to this call or it is on a targeted
entity, including members of targeted groups and scenes. Home Assistant attributes for
5 seconds after commanding a device, so slower changes of untargeted devices are missed.

With --response, the service's response data is printed instead, without waiting.
It cannot be combined with --wait. Credentials in either output and in error messages are
printed as REDACTED; a secret without a recognizable name or shape cannot be caught.

Home Assistant answers a call when the service is done. After 10 seconds without an answer
the command fails with timeout: the call was sent and may still succeed. This happens with
homeassistant.restart and with long scripts called as script.<name>; script.turn_on
returns at once.

  hactl call light.turn_on --area kitchen --data '{"brightness_pct": 50}'
  hactl call cover.open_cover --entity cover.garage --wait 30
  hactl call weather.get_forecasts --entity weather.home --data '{"type": "daily"}' --response`
  },
  parameters: {
    flags: {
      entity: targetFlag('entity'),
      area: targetFlag('area'),
      device: targetFlag('device'),
      floor: targetFlag('floor'),
      label: targetFlag('label'),
      data: {
        kind: 'parsed',
        parse: parseData,
        optional: true,
        brief: "The service's other fields, as a JSON object",
        placeholder: 'json'
      },
      response: {
        kind: 'boolean',
        optional: true,
        brief: "Print the service's response data instead of the changed states"
      },
      wait: {
        kind: 'parsed',
        parse: parseWait,
        optional: true,
        brief: `Seconds to collect changes after HA replies (default ${defaultWaitSeconds})`,
        placeholder: 'seconds'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        { brief: 'Service id, e.g. light.turn_on', placeholder: 'service', parse: parseServiceId }
      ]
    }
  },
  async func(flags, service) {
    if (flags.response === true && flags.wait !== undefined) {
      throw new UsageError('--wait cannot be combined with --response');
    }
    const { context, token } = await resolveActiveContext(this);
    const data = buildServiceData(flags);
    const session = await openHa(this.connect, context, token);
    try {
      await checkTargets(session, flags);
      const output =
        flags.response === true
          ? await callForResponse(session, service, data)
          : await callAndWatch(session, service, data, flags.wait ?? defaultWaitSeconds);
      printJson(this, redactData(output, token));
    } catch (error) {
      throw explain(service, error);
    } finally {
      session.close();
    }
  }
});
