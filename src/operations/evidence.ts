import { readFile } from 'node:fs/promises';
import type { Reference } from '../apply/store.ts';
import { ConfigError, UsageError } from '../core/errors.ts';
import { compact, isObject } from '../core/util.ts';
import { kinds, referenceRules, syncKind } from '../kinds/index.ts';
import type { GetEnv, Kind } from '../kinds/kind.ts';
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

export function desiredEvidence(
  kind: Kind,
  id: string,
  form: unknown,
  file?: string
): Evidence | undefined {
  const location = compact({ kind: kind.name, id, file });
  const source = kind.sourceDocuments;
  if (source && typeof form === 'string') {
    const document = source.inspect(Buffer.from(form));
    return { ...location, document, refs: source.references(document.body, referenceRules) };
  }
  const api = kind.documents;
  if (api) {
    const body = api.bodyKey && isObject(form) ? form[api.bodyKey] : form;
    if (body === undefined) return;
    const refs = api.references(body, referenceRules);
    if (!api.bodyKey) return { ...location, refs, document: apiDocument(body) };
    const key = api.bodyKey;
    return {
      ...location,
      document: apiDocument({ [key]: body }),
      refs: refs.map((r) => Object.assign({}, r, { path: `${key}.${r.path}` }))
    };
  }
  if (kind.sync?.localReferences && isObject(form))
    return { ...location, document: apiDocument(form), refs: kind.sync.localReferences(form) };
  return;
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
  for (const { name: kind, sourceDocuments: source, sync } of kinds) {
    if (sync?.deployedReferences) {
      const items = await sync.deployedReferences(env);
      if (typeof items === 'string') skipped.push({ kind, reason: items });
      else for (const item of items) documents.push({ kind, ...item, document: apiDocument(null) });
    }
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
export function evidenceIndex(
  source: 'workspace' | 'deployed' | 'projected',
  documents: Evidence[],
  omissions: readonly Omitted[] = []
) {
  const skipped = [...omissions];
  const matches = new Map<string, Map<string, Match>>();
  function add(kind: string, id: string, row: Match) {
    const key = `${kind}:${id}`;
    const group = matches.get(key) ?? new Map<string, Match>();
    group.set(JSON.stringify(row), row);
    matches.set(key, group);
  }
  let unresolvedTemplates = 0;
  for (const { refs, document, ...location } of documents) {
    for (const omission of document.skipped) skipped.push({ ...location, ...omission });
    const elements = new Map<string, string[]>();
    for (const item of document.strings) {
      const parent = item.path.replace(/\[\d+\]$/, '');
      if (!location.file || parent === item.path) continue;
      const key = JSON.stringify([parent, item.value]);
      const paths = elements.get(key) ?? [];
      paths.push(item.path);
      elements.set(key, paths);
    }
    for (const ref of refs) {
      const path = elements.get(JSON.stringify([ref.path, ref.id]))?.shift() ?? ref.path;
      add(ref.kind, ref.id, {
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
          add(kind, hit.id, {
            ...location,
            path,
            ...at(hit.offset),
            evidence: 'template',
            function: hit.form
          });
        }
        unresolvedTemplates += unresolved.length;
        for (const offset of unresolved)
          skipped.push({ ...location, path, ...at(offset), reason: 'unresolved_template' });
      }
    }
  }
  return {
    references: (kind: string, id: string) =>
      [...(matches.get(`${kind}:${id}`)?.values() ?? [])].sort(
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

export function evidenceReport(
  target: string,
  id: string,
  source: 'workspace' | 'deployed',
  documents: Evidence[],
  skipped: Omitted[] = []
) {
  const index = evidenceIndex(source, documents, skipped);
  return { references: index.references(target, id), coverage: index.coverage };
}
