import { referenceLocation } from '../apply/refs.ts';
import type { ResourceEnv } from '../apply/types.ts';
import { ConfigInvalidError } from '../core/errors.ts';
import { withHa } from '../ha/http.ts';
import { requireSshTarget } from '../ha/ssh.ts';
import { syncKind } from '../kinds/index.ts';
import { resolveActiveContext } from '../local/active.ts';
import { candidates, type Target } from './candidates.ts';
import { withWorkspace } from './guard.ts';
import { resolveReferences, planPush } from './plan.ts';
import { itemPath } from './workspace.ts';

function location({ kind, id }: Target, path = '$') {
  return { kind, id, file: itemPath(kind, id), path };
}
type Location = ReturnType<typeof location>;
type Issue = Location & {
  severity: 'error';
  code: string;
  message: string;
  target?: { kind: string; id: string };
};
type Deferred = Location &
  (
    | { check: string; reason: 'requires_deployment' }
    | {
        check: 'reference';
        reason: 'invalid_provider' | 'package_activation' | 'entity_registration';
        target: { kind: string; id: string };
      }
  );
function order(a: Location, b: Location) {
  return a.file.localeCompare(b.file) || a.path.localeCompare(b.path);
}

export async function checkWorkspace(
  context: ResourceEnv,
  flags: { strict?: boolean; references?: boolean }
) {
  return withWorkspace(context.cwd, { readOnly: true }, async (workspace) => {
    const issues: Issue[] = [];
    const deferred: Deferred[] = [];
    function error(item: Target, code: string, message: string, path = '$') {
      issues.push({ ...location(item, path), severity: 'error', code, message });
    }
    const { ops, checkLocal } = await candidates(workspace, undefined, (item, exc) => {
      const reason = exc.message.match(
        /is not valid YAML: [A-Z_]+(?: at line \d+, column \d+)?|must contain (?:exactly one YAML document|a YAML mapping)|Expected one UTF-8 YAML mapping|exceeds the \d+-byte input limit/
      )?.[0];
      error(
        item,
        exc.code,
        reason ?? 'Invalid workspace document; check the input format and required fields'
      );
    });
    const checked = ops.length + issues.length;
    if (ops.length) {
      const active = await resolveActiveContext(context);
      if (ops.some((op) => syncKind(op.kind).write.usesSsh)) requireSshTarget(active.context);
      await withHa(
        context,
        async ({ session, read }) => {
          const env = { session, active, context, read };
          const { ordered, conflicts } = await planPush(
            env,
            ops,
            workspace.stored ?? {},
            (item, exc) => {
              const reason = exc.message
                .replace(/"[^"]*"/g, '<field>')
                .split('\n')[0]
                ?.slice(0, 180);
              error(
                item,
                exc.code,
                exc.code === 'usage_error'
                  ? reason || 'Invalid resource configuration'
                  : exc.message
              );
            }
          );
          for (const { op } of conflicts)
            error(op, 'conflict', 'Live configuration differs from the lock or requires takeover');
          for (const { op, plan, type } of ordered) {
            if (!plan) continue;
            for (const problem of plan.errors ?? [])
              error(op, 'config_invalid', problem.message, problem.path);
            const check = syncKind(op.kind).sync.deferredCheck;
            if (check) deferred.push({ ...location(op), check, reason: 'requires_deployment' });
            if (type === 'deferred')
              deferred.push({
                ...location(op),
                check: 'entity_registration',
                reason: 'requires_deployment'
              });
          }
          if (flags.references) {
            for (const { step, ref, status } of await resolveReferences(env, ordered, issues)) {
              const at = { ...location(step.op), ...referenceLocation(ref) };
              if (status !== 'missing' && status !== 'removed') {
                deferred.push({ ...at, check: 'reference', reason: status });
                continue;
              }
              issues.push({
                ...at,
                severity: 'error',
                code: 'not_found',
                message: `Missing ${ref.kind} "${ref.id}"`
              });
            }
          }
        },
        active
      );
      // eslint-disable-next-line no-await-in-loop -- Avoid reopening every component tree at once.
      for (const op of ops) await checkLocal(op);
    }
    issues.sort((a, b) => order(a, b) || a.code.localeCompare(b.code));
    deferred.sort((a, b) => order(a, b) || a.check.localeCompare(b.check));
    if (flags.strict && issues.length)
      throw new ConfigInvalidError(
        issues.map((i) => `${i.file} at ${i.path}: ${i.message}`).join('; ')
      );
    return { valid: issues.length === 0, checked, issues, deferred };
  });
}
