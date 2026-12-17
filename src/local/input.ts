import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isScalar, parseAllDocuments, visit } from 'yaml';
import { UsageError } from '../core/errors.ts';
import { errorMessage } from '../core/util.ts';
import { isNotFound } from './json-file.ts';

const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_INPUT_DEPTH = 32;
const MAX_INPUT_NODES = 50_000;
const MAX_INPUT_ALIASES = 50;

const allowedYamlTags = new Set([
  'tag:yaml.org,2002:null',
  'tag:yaml.org,2002:bool',
  'tag:yaml.org,2002:int',
  'tag:yaml.org,2002:float',
  'tag:yaml.org,2002:str',
  'tag:yaml.org,2002:seq',
  'tag:yaml.org,2002:map'
]);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};

/** Validates JSON-compatibility, nesting depth, and total node count. */
function validateJsonValue(value: unknown, source: string): void {
  let nodes = 0;
  const walk = (item: unknown, depth: number): void => {
    nodes++;
    if (nodes > MAX_INPUT_NODES) {
      throw new UsageError(`${source} exceeds the ${MAX_INPUT_NODES}-node limit after expansion`);
    }
    if (depth > MAX_INPUT_DEPTH) {
      throw new UsageError(`${source} exceeds the maximum nesting depth of ${MAX_INPUT_DEPTH}`);
    }
    if (item === null || typeof item === 'boolean') {
      return;
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) {
        throw new UsageError(`${source} contains a non-JSON number (${String(item)})`);
      }
      return;
    }
    if (typeof item === 'string') {
      return;
    }
    if (Array.isArray(item)) {
      for (const element of item) {
        walk(element, depth + 1);
      }
      return;
    }
    if (isPlainObject(item)) {
      for (const child of Object.values(item)) {
        walk(child, depth + 1);
      }
      return;
    }
    throw new UsageError(`${source} contains a non-JSON value`);
  };
  walk(value, 0);
}

/** Parses one YAML 1.2 mapping of JSON-compatible values with strict safety bounds. */
export function parseYamlMapping(
  text: string,
  source: string,
  inspect?: (doc: ReturnType<typeof parseAllDocuments>[number]) => void
): Record<string, unknown> {
  if (Buffer.byteLength(text, 'utf8') > MAX_INPUT_BYTES) {
    throw new UsageError(`${source} exceeds the ${MAX_INPUT_BYTES}-byte input limit`);
  }
  const docs = parseAllDocuments(text, {
    schema: 'core',
    uniqueKeys: true,
    strict: true
  });
  if (docs.length !== 1) {
    throw new UsageError(`${source} must contain exactly one YAML document`);
  }
  const doc = docs[0]!;
  if (doc.errors.length > 0) {
    const problem = doc.errors[0]!;
    const pos = problem.linePos?.[0];
    throw new UsageError(
      `${source} is not valid YAML: ${problem.code}${pos ? ` at line ${pos.line}, column ${pos.col}` : ''}`
    );
  }
  if (doc.warnings.length > 0) {
    throw new UsageError(
      `${source} uses unsupported YAML syntax: ${doc.warnings[0]!.message.split('\n')[0]}`
    );
  }
  if (doc.contents === null) {
    throw new UsageError(`${source} must contain a YAML mapping`);
  }
  visit(doc, {
    Node(_, node) {
      if ('tag' in node && typeof node.tag === 'string' && !allowedYamlTags.has(node.tag)) {
        throw new UsageError(`${source} uses disallowed YAML tag "${node.tag}"`);
      }
    },
    Pair(_, pair) {
      if (!isScalar(pair.key) || typeof pair.key.value !== 'string') {
        throw new UsageError(`${source} contains a non-string YAML mapping key`);
      }
    }
  });
  let value: unknown;
  try {
    value = doc.toJS({ maxAliasCount: MAX_INPUT_ALIASES });
  } catch (exc) {
    throw new UsageError(`${source} cannot be expanded: ${errorMessage(exc)}`);
  }
  if (!isPlainObject(value)) {
    throw new UsageError(`${source} must contain a YAML mapping, not a scalar or list`);
  }
  validateJsonValue(value, source);
  inspect?.(doc);
  return value;
}

type InputContext = { cwd: string; readStdin: (exact?: boolean) => Promise<string> };

export function readFileInput(
  context: InputContext,
  path: string
): Promise<Record<string, unknown>>;
export function readFileInput<T>(
  context: InputContext,
  path: string,
  parseSource: (bytes: Buffer) => T
): Promise<T>;
export async function readFileInput(
  context: InputContext,
  path: string,
  parseSource?: (bytes: Buffer) => unknown
) {
  let data: Buffer | string;
  try {
    data =
      path === '-'
        ? await context.readStdin(!!parseSource)
        : await readFile(resolve(context.cwd, path));
  } catch (exc) {
    if (parseSource) throw new UsageError('Cannot read --file as UTF-8 source');
    throw new UsageError(
      isNotFound(exc)
        ? `file "${path}" does not exist`
        : `cannot read "${path}": ${errorMessage(exc)}`
    );
  }
  if (parseSource) return parseSource(typeof data === 'string' ? Buffer.from(data) : data);
  return parseYamlMapping(data.toString(), path === '-' ? 'standard input' : `"${path}"`);
}
