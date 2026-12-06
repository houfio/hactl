import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { printJson, type HactlContext } from '../context.ts';
import { UsageError } from '../errors.ts';
import { isNotFound } from '../json-file.ts';
import { redactData, redactText } from '../redact.ts';
import { diffSnapshots, snapshotFile, type SnapshotFile } from '../snapshot.ts';
import { buildSnapshot, readInstance } from './instance.ts';

interface DiffFlags {
  readonly exitCode?: boolean;
}

/** Reads the snapshot file (`-` for stdin) and validates it before any connection. */
async function readSnapshot(context: HactlContext, path: string): Promise<SnapshotFile> {
  let text: string;
  try {
    text =
      path === '-' ? await context.readStdin() : await readFile(resolve(context.cwd, path), 'utf8');
  } catch (exc) {
    throw new UsageError(
      isNotFound(exc)
        ? `file "${path}" does not exist`
        : `cannot read "${path}": ${exc instanceof Error ? exc.message : String(exc)}`
    );
  }
  const source = path === '-' ? 'standard input' : `"${path}"`;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new UsageError(
      `${source} is not valid JSON; \`hactl snapshot\` writes the file hactl diff reads`
    );
  }
  const snapshot = snapshotFile(data);
  if (snapshot instanceof type.errors) {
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
input) — anything that is not one fails usage_error before connecting — then
captures the active context under the snapshot's recorded "scope" and prints the
field-level JSON diff. The snapshot is not tied to a context. If a scoped area,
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
    const { data, token } = await readInstance(this);
    const live = redactData(
      buildSnapshot(data, snapshot.scope, this.now().toISOString()),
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
