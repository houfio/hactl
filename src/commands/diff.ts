import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import { ConflictError, UsageError } from '../errors.ts';
import { redactData, redactText } from '../redact.ts';
import { diffSnapshots, snapshotFile, targetFingerprint, type SnapshotFile } from '../snapshot.ts';
import { isObject } from '../util.ts';
import { buildSnapshot, entitiesInScope, readInstance } from './instance.ts';
import { readJsonInput } from './json-input.ts';

interface DiffFlags {
  readonly exitCode?: boolean;
  readonly crossInstance?: boolean;
}

async function readSnapshot(context: HactlContext, path: string): Promise<SnapshotFile> {
  const { data, source } = await readJsonInput(
    context,
    path,
    '`hactl snapshot` writes the file hactl diff reads'
  );
  const snapshot = snapshotFile(data);
  if (snapshot instanceof type.errors) {
    const version = isObject(data) ? data['schemaVersion'] : undefined;
    if (typeof version === 'number' && version !== 3) {
      throw new UsageError(
        `${source} is a version-${version} snapshot, which hactl no longer reads`,
        'Capture a new snapshot with `hactl snapshot`.'
      );
    }
    throw new UsageError(
      `${source} is not a snapshot \`hactl snapshot\` wrote: ${redactText(snapshot.summary)}`
    );
  }
  return snapshot;
}

export const diffCommand = buildCommand<DiffFlags, [string], HactlContext>({
  docs: {
    brief: 'Diff the live instance against a saved snapshot',
    fullDescription: `Diff the live instance against a saved snapshot

Reads a snapshot file written by \`hactl snapshot\` (<path>, or - for standard
input), then captures the active context under the snapshot's recorded "scope"
and prints the field-level JSON diff. Input that is not a snapshot in the
current format (schemaVersion 3) fails usage_error before connecting.

Before connecting, the snapshot's "targetFingerprint" (a hash of context name
and normalized URL) is checked: a different name or URL fails conflict unless
--cross-instance is given, which runs the normal diff and never reports the
fingerprint as a change. Contexts aliasing the same instance need it too.
An instance replaced at the same URL is not detected. A scoped area, floor or
label ID gone from the instance fails not_found.

Identical prints exactly { "changed": false }. Otherwise
{ "changed": true, "entities", "devices", "areas", "floors", "labels",
"configEntries" } with the sections that differ — "configEntries" holds the
integration config entries of the scoped entities and devices, or all of them
unscoped. "added" and "removed" list full items. "changed" lists
{ "id", "changes": { <field>: { "before", "after" } } }. Empty lists and absent
sides are omitted. Attribute changes appear as "attributes.<key>" when
attributes were captured. Capture time and last-changed timestamps are not
compared. Any other recorded field that differs counts as drift.

Either result exits 0. --exit-code gives 2 on drift (diff still printed) and 0
when identical. Failures keep their normal exit status and write no diff.

Values that redact to the same REDACTED are not reported. Recognizable secrets
print as REDACTED. Others may not, so review output before sharing it.

  hactl diff /tmp/before.json
  hactl snapshot | hactl diff -
  hactl diff /tmp/baseline.json --exit-code`
  },
  parameters: {
    flags: {
      exitCode: {
        kind: 'boolean',
        optional: true,
        brief: 'Exit with status 2 instead of 0 when the instance drifted'
      },
      crossInstance: {
        kind: 'boolean',
        optional: true,
        brief: 'Compare even if the snapshot came from another context or URL'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        { brief: 'Snapshot file, or - for standard input', placeholder: 'path', parse: String }
      ]
    }
  },
  async func(this: HactlContext, flags, path) {
    const snapshot = await readSnapshot(this, path);
    const active = await resolveActiveContext(this);
    if (
      flags.crossInstance !== true &&
      snapshot.targetFingerprint !== targetFingerprint(active.context)
    ) {
      throw new ConflictError(
        `the snapshot was captured from another context or URL than "${active.context.name}"`,
        'Run diff with the context the snapshot was captured from, e.g. via HACTL_CONTEXT, or pass --cross-instance to compare anyway.'
      );
    }
    const { data, token } = await readInstance(this, active, (read) =>
      entitiesInScope(read, snapshot.scope).map((entity) => entity.id)
    );
    const live = redactData(
      buildSnapshot(
        data,
        snapshot.scope,
        this.now().toISOString(),
        targetFingerprint(active.context)
      ),
      token
    ) as SnapshotFile;
    const diff = diffSnapshots(snapshot, live);
    if (diff === undefined) {
      printJson(this, { changed: false });
      return;
    }
    printJson(this, redactData(diff, token));
    if (flags.exitCode === true) {
      this.process.exitCode = 2;
    }
  }
});
