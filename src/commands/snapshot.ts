import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import { UsageError } from '../errors.ts';
import { writeJsonFile } from '../json-file.ts';
import { redactData } from '../redact.ts';
import { targetFingerprint } from '../snapshot.ts';
import { errorMessage } from '../util.ts';
import { filterFlag } from './get/read.ts';
import { buildSnapshot, readInstance } from './instance.ts';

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
    brief: 'Capture a redacted point-in-time snapshot of the instance',
    fullDescription: `Capture a redacted point-in-time snapshot of the instance

Prints a JSON snapshot of the active context, or writes it with --out:
{ "schemaVersion": 2, "capturedAt", "targetFingerprint", "scope", "entities",
"devices", "areas", "floors", "labels" }. "capturedAt" is an ISO 8601 UTC
timestamp. Each section is a JSON array sorted by "id" with absent fields
omitted, so the file can be diffed by \`hactl diff\`. Unlike \`hactl overview\`'s counts, this is a
scoped comparison baseline: fields it does not record are never diffed.

"targetFingerprint" is an opaque SHA-256 hash of the context name and its
normalized URL — the file stores neither the URL nor credentials, and \`hactl diff\`
checks it against the active context but never reports it as a change. It is not
an anonymity guarantee: anyone who can guess the context name and URL can confirm
the fingerprint.

--domain, --area, --floor and --label scope the capture exactly like
\`hactl get entities\`: they intersect, an unknown area, floor or label is
not_found, and an unknown domain just matches nothing. Normally only entities
with a state are captured; --all adds registry-only entities, which have no
"state". With an entity filter, "entities" holds the
filtered entities and the other sections hold what they reference: devices the
entities sit on, areas of entities and devices plus their floors, labels on any
of them, plus the filter's own area, floor or label. Without those filters, every
device, area, floor and label is captured.
The given flags are recorded in "scope"; \`hactl diff\` applies them automatically.

Entities carry { "id", "name", "state", "area", "areaFrom", "device",
"integration", "disabled" }, devices/areas/floors/labels their \`hactl get\` list
fields. --attributes adds each entity's attributes — left out by default to keep
the snapshot compact and quiet, since attribute values change often.

--out <path> writes or replaces the file atomically (mode 0600, subject to the
umask). It prints { "path", "counts" } instead of the snapshot, with the path
as supplied and a count for each of the five item sections.

Credentials are printed as REDACTED in output and files, including states of
password helpers and recognizable secret fields in attributes; a secret without
a recognizable name or shape cannot be caught — review a file before sharing it.
This command only reads from Home Assistant; the reads are not atomic. It does
not capture editor configs or serve as a backup for rollback.

Replace the example scope IDs with ones from your instance.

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
        brief: "Capture each entity's attributes (redacted) for attribute-level diffs"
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
    const { data, token } = await readInstance(this, active);
    const snapshot = buildSnapshot(
      data,
      {
        domain: flags.domain,
        area: flags.area,
        floor: flags.floor,
        label: flags.label,
        all: flags.all,
        attributes: flags.attributes
      },
      this.now().toISOString(),
      targetFingerprint(active.context)
    );
    const safe = redactData(snapshot, token);
    if (flags.out === undefined) {
      printJson(this, safe);
      return;
    }
    const path = resolve(this.cwd, flags.out);
    if ((await stat(path).catch(() => undefined))?.isDirectory() === true) {
      throw new UsageError(`--out "${flags.out}" is a directory`);
    }
    try {
      await writeJsonFile(path, safe);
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
        labels: snapshot.labels.length
      }
    });
  }
});
