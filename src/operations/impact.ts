import type { ApplyPlan, previewPlan } from '../apply/apply.ts';
import { haReader } from '../ha/http.ts';
import type { Identity, WriteEnv } from '../kinds/kind.ts';
import { deployedEvidence, desiredEvidence, evidenceIndex } from './evidence.ts';

interface Preview {
  plan: ApplyPlan;
  preview: Awaited<ReturnType<typeof previewPlan>>;
  file?: string;
}

const key = ({ kind, id }: Identity) => `${kind}:${id}`;

export async function addImpact(env: WriteEnv, rows: Preview[]) {
  const removals = rows.filter(
    ({ plan }) => plan.operation === 'delete' || (plan.kind.canRename && plan.desired?.changed)
  );
  if (!removals.length) return;
  const read = haReader(env.session);
  const { documents, skipped } = await deployedEvidence({ ...env, read });
  const projected = new Map(documents.map((doc) => [key(doc), doc]));
  const surviving = new Set<string>();
  for (const {
    plan: { kind, id, desired, operation },
    file
  } of rows) {
    if (operation === 'noop') continue;
    const address = key({ kind: kind.name, id });
    projected.delete(address);
    if (!desired) continue;
    const document = desiredEvidence(kind, id, desired.form, file);
    if (document) projected.set(address, document);
    // A proposed creation may receive a different ID from HA.
    if (operation === 'update' && !desired.changed && kind.sync?.provides && kind.removedTargets) {
      // eslint-disable-next-line no-await-in-loop -- Identity lookups share cached registry reads.
      const existing = await kind.removedTargets(id, read, undefined);
      for (const target of existing.targets) surviving.add(key(target));
    }
  }
  const affected = await Promise.all(
    removals.map(async (row) => {
      const { kind, id } = row.plan;
      const { targets, complete } = (await kind.removedTargets?.(id, read, row.preview.diff)) ?? {
        targets: [],
        complete: false
      };
      const unique = new Map(targets.map((target) => [key(target), target]));
      for (const address of unique.keys()) {
        if (surviving.has(address)) unique.delete(address);
        else projected.delete(address);
      }
      return {
        row,
        complete,
        targets: [...unique.values()].sort(
          (a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)
        )
      };
    })
  );
  const index = evidenceIndex('projected', [...projected.values()], skipped);
  for (const {
    row: { preview },
    targets,
    complete
  } of affected) {
    const references = targets.flatMap((target) =>
      index.references(target.kind, target.id).map((match) => Object.assign({ target }, match))
    );
    const coverage = complete
      ? index.coverage
      : {
          ...index.coverage,
          complete: false,
          skipped: [
            ...index.coverage.skipped,
            { kind: preview.kind, id: preview.id, reason: 'unresolved_identity' }
          ]
        };
    Object.assign(preview, { impact: { targets, references, coverage } });
  }
}
