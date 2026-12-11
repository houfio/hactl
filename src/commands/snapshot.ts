import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import { UsageError } from '../errors.ts';
import { writeTextFile } from '../json-file.ts';
import { scrubText } from '../secret.ts';
import { targetFingerprint } from '../snapshot.ts';
import { errorMessage, jsonText } from '../util.ts';
import { filterFlag } from './get/read.ts';
import { buildSnapshot, entitiesInScope, readInstance } from './instance.ts';

interface SnapshotFlags {
  readonly domain?: string;
  readonly area?: string;
  readonly floor?: string;
  readonly label?: string;
  readonly all?: boolean;
  readonly attributes?: boolean;
  readonly out?: string;
}

export const snapshotCommand = buildCommand<SnapshotFlags, [], HactlContext>({
  docs: {
    brief: 'Capture a point-in-time snapshot of the instance',
    fullDescription: `Capture a point-in-time snapshot of the instance

Prints a JSON snapshot, or writes it with --out:
{ "schemaVersion": 3, "capturedAt", "targetFingerprint", "scope", "entities",
"devices", "areas", "floors", "labels", "configEntries" }. "capturedAt" is
ISO 8601 UTC. Each section is a JSON array sorted by "id" with absent fields
omitted, so \`hactl diff\` can compare it. Unlike \`hactl overview\`'s counts,
this is a scoped baseline: fields it does not record are never diffed.

"targetFingerprint" is an opaque SHA-256 of the context name and normalized URL.
The file stores neither URL nor credentials. \`hactl diff\` checks it against the
active context but never reports it as a change. It is not an anonymity
guarantee: anyone who can guess the name and URL can confirm the fingerprint.

--domain, --area, --floor and --label scope the capture exactly like
\`hactl get entities\`: they intersect, an unknown area, floor or label is
not_found, an unknown domain just matches nothing. Normally only entities with
a state are captured. --all adds registry-only entities. With an entity filter,
the other sections hold what the filtered entities reference: their devices,
areas and floors, labels on any of them, the config entries of the entities
and devices, plus the filter's own area, floor or label. Without filters,
every device, area, floor, label and config entry is captured.
The flags are recorded in "scope" and \`hactl diff\` applies them automatically.

Entities carry { "id", "name", "state", "area", "areaFrom", "device",
"integration", "disabled", "labels", "aliases", "hidden", "icon" }; devices
{ "id", "name", "area", "manufacturer", "model", "integrations", "labels",
"disabled", "via", "entryType" }; areas { "id", "name", "floor", "labels",
"aliases", "icon" }; floors and labels their \`hactl get\` single-item fields;
config entries { "id", "domain", "title", "state", "disabled" }.
--attributes adds each entity's attributes, left out by default to keep the
snapshot compact and quiet, since attribute values change often.

--out <path> writes or replaces the file atomically (mode 0600, subject to the
umask) and prints { "path", "counts" } instead: the path as supplied and a count
per item section.

The reads are not atomic. This is not a backup for rollback: editor configs are
not captured. Occurrences of the active token are written as REDACTED; other
credentials such as webhook IDs appear as stored, so review a file before
sharing it.

  hactl snapshot
  hactl snapshot --area kitchen --out /tmp/before.json
  hactl snapshot --domain light --attributes
  hactl snapshot --all --out /tmp/baseline.json`
  },
  parameters: {
    flags: {
      domain: filterFlag('Only entities in this domain, e.g. light', 'domain'),
      area: filterFlag('Only entities in this area', 'id'),
      floor: filterFlag('Only entities in an area on this floor', 'id'),
      label: filterFlag('Only entities with this label', 'id'),
      all: { kind: 'boolean', optional: true, brief: 'Also capture registry-only entities' },
      attributes: {
        kind: 'boolean',
        optional: true,
        brief: "Capture each entity's attributes for attribute-level diffs"
      },
      out: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Write the snapshot to this file atomically instead of printing it',
        placeholder: 'path'
      }
    }
  },
  async func(this: HactlContext, flags) {
    const active = await resolveActiveContext(this);
    const scope = {
      domain: flags.domain,
      area: flags.area,
      floor: flags.floor,
      label: flags.label,
      all: flags.all,
      attributes: flags.attributes
    };
    const { token } = active;
    const { data } = await readInstance(this, active, (read) =>
      entitiesInScope(read, scope).map((entity) => entity.id)
    );
    const snapshot = buildSnapshot(
      data,
      scope,
      this.now().toISOString(),
      targetFingerprint(active.context)
    );
    if (flags.out === undefined) {
      printJson(this, snapshot);
      return;
    }
    const path = resolve(this.cwd, flags.out);
    if ((await stat(path).catch(() => undefined))?.isDirectory() === true) {
      throw new UsageError(`--out "${flags.out}" is a directory`);
    }
    try {
      await writeTextFile(path, scrubText(jsonText(snapshot), token));
    } catch (exc) {
      throw new UsageError(`cannot write --out "${flags.out}": ${errorMessage(exc)}`);
    }
    printJson(this, {
      path: flags.out,
      counts: {
        entities: snapshot.entities.length,
        devices: snapshot.devices.length,
        areas: snapshot.areas.length,
        floors: snapshot.floors.length,
        labels: snapshot.labels.length,
        configEntries: snapshot.configEntries.length
      }
    });
  }
});
