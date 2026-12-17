import { readFile } from 'node:fs/promises';
import type { Reference } from '../apply/store.ts';
import { ConfigError, UsageError } from '../core/errors.ts';
import { compact, isObject } from '../core/util.ts';
import { kinds, referenceRules, syncKind } from '../kinds/index.ts';
import type { GetEnv } from '../kinds/kind.ts';
import { inspectYaml, type EvidenceDocument } from '../local/evidence.ts';
import { parseYamlMapping } from '../local/input.ts';
import { withWorkspace } from '../sync/guard.ts';
import { workspaceItems } from '../sync/lock.ts';
import { itemPath } from '../sync/workspace.ts';
import { scanDocuments, documentKinds } from './documents.ts';

const recognizers = kinds.flatMap(({ name, reference }) =>
  reference?.template ? [{ kind: name, inspect: reference.template }] : []
);

interface Location {
  kind: string;
  id: string;
  file?: string;
}
export interface Evidence extends Location {
  refs: readonly Reference[];
  document: EvidenceDocument;
}

export async function workspaceEvidence(cwd: string) {
  return withWorkspace(cwd, { readOnly: true }, async ({ root, stored }) => {
    const documents: Evidence[] = [];
    for (const { kind, id, path } of await workspaceItems(root, stored)) {
      const { documents: api, sourceDocuments: source, sync } = syncKind(kind);
      if (!path || (!api && !source && !sync.localReferences)) continue;
      const file = itemPath(kind, id);
      // eslint-disable-next-line no-await-in-loop -- Bound file reads to one document.
      const bytes = await readFile(path).catch(() => {
        throw new ConfigError(`Cannot read ${file}`);
      });
      try {
        if (source) {
          const document = source.inspect(bytes);
          documents.push({
            kind,
            id,
            file,
            document,
            refs: source.references(document.body, referenceRules)
          });
        } else {
          const text = bytes.toString('utf8');
          parseYamlMapping(text, file, (doc) => {
            const document = inspectYaml(text, doc);
            const key = api?.bodyKey;
            const body = key && isObject(document.body) ? document.body[key] : document.body;
            if (key && body === undefined) return;
            const refs = api
              ? api.references(body, referenceRules)
              : isObject(body)
                ? (sync.localReferences?.(body) ?? [])
                : [];
            if (key)
              document.strings = document.strings.filter(
                (s) => s.path === key || s.path.startsWith(`${key}.`)
              );
            documents.push({
              kind,
              id,
              file,
              document,
              refs: key
                ? refs.map((ref) => Object.assign({}, ref, { path: `${key}.${ref.path}` }))
                : refs
            });
          });
        }
      } catch (error) {
        if (error instanceof UsageError)
          throw new ConfigError(`Cannot inspect invalid document ${file}`);
        throw error;
      }
    }
    return documents;
  });
}

interface Omitted {
  kind: string;
  id?: string;
  file?: string;
  path?: string;
  line?: number;
  reason: string;
}
function apiDocument(body: unknown): EvidenceDocument {
  const strings: EvidenceDocument['strings'] = [];
  function walk(value: unknown, path: string) {
    if (typeof value === 'string') strings.push({ path, value });
    else if (Array.isArray(value)) value.forEach((child, i) => walk(child, `${path}[${i}]`));
    else if (isObject(value))
      for (const [key, child] of Object.entries(value)) walk(child, path ? `${path}.${key}` : key);
  }
  walk(body, '');
  return { body, strings, lines: new Map(), skipped: [] };
}

export async function deployedEvidence(env: GetEnv) {
  const documents: Evidence[] = await scanDocuments(
    env,
    new Set(documentKinds),
    ({ kind, references }, { id }, body) => [
      { kind, id, refs: references(body, referenceRules), document: apiDocument(body) }
    ]
  );
  const skipped: Omitted[] = [];
  /* eslint-disable no-await-in-loop -- Do not launch concurrent SSH reads. */
  for (const { name: kind, sourceDocuments: source } of kinds) {
    if (!source) continue;
    const items = await source.list(env);
    if (typeof items === 'string') {
      skipped.push({ kind, reason: items });
      continue;
    }
    for (const { id, file, load } of items) {
      const bytes = await load();
      try {
        const document = source.inspect(bytes);
        documents.push({
          kind,
          id,
          file,
          document,
          refs: source.references(document.body, referenceRules)
        });
      } catch (error) {
        if (error instanceof UsageError)
          throw new ConfigError(`Cannot inspect invalid document ${file}`);
        throw error;
      }
    }
  }
  /* eslint-enable no-await-in-loop */
  return { documents, skipped };
}

type Match = Location & { path: string; line?: number } & (
    | { evidence: 'literal' }
    | { evidence: 'template'; function: string }
  );
function order(a: Omit<Omitted, 'reason'>, b: Omit<Omitted, 'reason'>) {
  return (
    a.kind.localeCompare(b.kind) ||
    (a.id ?? '').localeCompare(b.id ?? '') ||
    (a.path ?? '').localeCompare(b.path ?? '') ||
    (a.line ?? 0) - (b.line ?? 0)
  );
}
export function evidenceReport(
  target: string,
  id: string,
  source: 'workspace' | 'deployed',
  documents: Evidence[],
  skipped: Omitted[] = []
) {
  const matches = new Map<string, Match>();
  const add = (row: Match) => matches.set(JSON.stringify(row), row);
  let unresolvedTemplates = 0;
  for (const { refs, document, ...location } of documents) {
    for (const omission of document.skipped) skipped.push({ ...location, ...omission });
    const elements = new Map<string, string[]>();
    for (const item of document.strings) {
      const parent = item.path.replace(/\[\d+\]$/, '');
      if (!location.file || item.value !== id || parent === item.path) continue;
      const paths = elements.get(parent) ?? [];
      paths.push(item.path);
      elements.set(parent, paths);
    }
    for (const ref of refs) {
      if (ref.kind !== target || ref.id !== id) continue;
      const path = elements.get(ref.path)?.shift() ?? ref.path;
      add({
        ...location,
        path,
        evidence: 'literal',
        ...compact({ line: document.lines.get(path) })
      });
    }
    for (const { path, value, line } of document.strings) {
      if (!value.includes('{') || /(^|\.)(description|alias|name_override)$/.test(path)) continue;
      for (const { kind, inspect } of recognizers) {
        const { matches: hits, unresolved } = inspect(value);
        const at = (offset: number) =>
          line === undefined ? {} : { line: line + value.slice(0, offset).split('\n').length - 1 };
        for (const hit of hits) {
          if (target === kind && hit.id === id)
            add({ ...location, path, ...at(hit.offset), evidence: 'template', function: hit.form });
        }
        unresolvedTemplates += unresolved.length;
        for (const offset of unresolved)
          skipped.push({ ...location, path, ...at(offset), reason: 'unresolved_template' });
      }
    }
  }
  return {
    references: [...matches.values()].sort(
      (a, b) => order(a, b) || a.evidence.localeCompare(b.evidence)
    ),
    coverage: {
      source,
      documents: documents.length,
      complete: !skipped.length,
      unresolvedTemplates,
      skipped: skipped.sort(order)
    }
  };
}
