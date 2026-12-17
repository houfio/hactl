import { isMap, isScalar, isSeq, LineCounter, type Document } from 'yaml';

export interface Omission {
  path: string;
  reason: string;
  line?: number;
}
export interface EvidenceDocument {
  body: unknown;
  lines: Map<string, number>;
  skipped: Omission[];
  strings: { path: string; value: string; line?: number }[];
}

/** Keep YAML ranges without expanding aliases or reading opaque tag values. */
export function inspectYaml(text: string, doc: Document): EvidenceDocument {
  const counter = new LineCounter();
  counter.addNewLine(0);
  for (const match of text.matchAll(/\n/g)) counter.addNewLine(match.index + 1);
  const lines = new Map<string, number>();
  const skipped: Omission[] = [];
  const strings: EvidenceDocument['strings'] = [];
  function walk(node: unknown, path: string): unknown {
    if (!node) return null;
    if (!isMap(node) && !isSeq(node) && !isScalar(node)) {
      skipped.push({ path, reason: 'alias' });
      return null;
    }
    const start = node.range?.[0] ?? 0;
    const line = counter.linePos(start).line;
    lines.set(path, line);
    if (node.tag?.startsWith('!')) {
      skipped.push({ path, line, reason: 'opaque_tag' });
      return null;
    }
    if (isSeq(node)) return node.items.map((child, i) => walk(child, `${path}[${i}]`));
    if (isMap(node)) {
      const result: Record<string, unknown> = Object.create(null);
      for (const pair of node.items) {
        if (
          !isScalar(pair.key) ||
          typeof pair.key.value !== 'string' ||
          pair.key.tag?.startsWith('!') ||
          pair.key.value === '<<'
        ) {
          skipped.push({ path: path || '$', line, reason: 'unsupported_key' });
          continue;
        }
        const key = pair.key.value;
        result[key] = walk(pair.value, path ? `${path}.${key}` : key);
      }
      return result;
    }
    if (typeof node.value === 'string') {
      const block = node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED';
      const raw = text.slice(start, node.range?.[1]);
      const value = block ? raw.slice(raw.indexOf('\n') + 1) : node.value;
      const reliable = block || (!raw.includes('\n') && !value.includes('\n'));
      strings.push({ path, value, ...(reliable ? { line: line + Number(block) } : {}) });
    }
    return node.value;
  }
  return { body: walk(doc.contents, ''), lines, skipped, strings };
}
