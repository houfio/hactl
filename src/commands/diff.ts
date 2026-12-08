import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import { ConflictError, UsageError } from '../errors.ts';
import { redactData, redactText } from '../redact.ts';
import { diffSnapshots, snapshotFile, targetFingerprint, type SnapshotFile } from '../snapshot.ts';
import { isObject } from '../util.ts';
import { buildSnapshot, readInstance } from './instance.ts';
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
    if (isObject(data) && data['schemaVersion'] === 1) {
      throw new UsageError(
        `${source} is a version-1 snapshot, which hactl no longer reads`,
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
input) — anything that is not one fails usage_error before connecting, as does a
version-1 snapshot — then captures the active context under the snapshot's
recorded "scope" and prints the field-level JSON diff. Before connecting, the
snapshot's "targetFingerprint" is checked against the active context: a different
context name or URL fails conflict unless --cross-instance is given, which runs
the normal diff and never reports the fingerprint as a change. Contexts that
alias the same instance also need --cross-instance. The check compares a hash of
the name and normalized URL; it cannot detect an instance replaced at the same
URL. If a scoped area,
floor or label ID no longer exists there, diff fails with not_found.

Identical prints exactly { "changed": false }. Otherwise prints
{ "changed": true, "entities", "devices", "areas", "floors", "labels" } with the
sections that differ. "added" and "removed" list full items; "changed" lists
{ "id", "changes": { <field>: { "before", "after" } } }. Empty lists and absent
sides are omitted. Attribute changes appear as "attributes.<key>" when
attributes were captured. Capture time and the state's last-changed timestamp
are not compared; any recorded field that differs still counts as drift.

By default, either result exits with status 0. With --exit-code the exit status is 2
on drift (the diff is still printed, with nothing on stderr) and 0 when identical.
Failures keep their normal exit status and write no diff.

Recognizable credentials are replaced with REDACTED, so changes that redact to the
same value are not reported. Review output before sharing it; a secret without
a recognizable name or shape can remain. This command only reads from Home Assistant.

Replace the example path with one of your snapshots.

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
    const { data, token } = await readInstance(this, active);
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
