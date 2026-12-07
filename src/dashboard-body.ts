import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isScalar, parseAllDocuments, parseDocument, visit } from 'yaml';
import type { HactlContext } from './context.ts';
import { UsageError } from './errors.ts';
import { isNotFound } from './json-file.ts';

export const MAX_DASHBOARD_INPUT_BYTES = 1024 * 1024;
export const MAX_DASHBOARD_DEPTH = 32;
export const MAX_DASHBOARD_NODES = 50_000;
export const MAX_DASHBOARD_PATCH_OPS = 500;
export const MAX_DASHBOARD_ALIASES = 50;

const redactionPlaceholder = 'REDACTED';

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

async function readBoundedText(
  context: HactlContext,
  path: string
): Promise<{ readonly source: string; readonly text: string }> {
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
  if (Buffer.byteLength(text, 'utf8') > MAX_DASHBOARD_INPUT_BYTES) {
    throw new UsageError(
      `${source} exceeds the ${MAX_DASHBOARD_INPUT_BYTES}-byte dashboard input limit`
    );
  }
  return { source, text };
}

/** Validates JSON-compatibility, nesting depth, total node count, and absence of redaction placeholders. */
function validateJsonValue(value: unknown, source: string, rejectRedacted: boolean): void {
  let nodes = 0;
  const walk = (item: unknown, depth: number): void => {
    nodes++;
    if (nodes > MAX_DASHBOARD_NODES) {
      throw new UsageError(
        `${source} exceeds the ${MAX_DASHBOARD_NODES}-node limit after expansion`
      );
    }
    if (depth > MAX_DASHBOARD_DEPTH) {
      throw new UsageError(`${source} exceeds the maximum nesting depth of ${MAX_DASHBOARD_DEPTH}`);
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
      if (rejectRedacted && item.includes(redactionPlaceholder)) {
        throw new UsageError(
          `${source} contains a "${redactionPlaceholder}" placeholder; replace redacted values before applying`
        );
      }
      return;
    }
    if (Array.isArray(item)) {
      for (const element of item) {
        walk(element, depth + 1);
      }
      return;
    }
    if (isPlainObject(item)) {
      for (const [key, child] of Object.entries(item)) {
        if (rejectRedacted && key.includes(redactionPlaceholder)) {
          throw new UsageError(
            `${source} contains a "${redactionPlaceholder}" placeholder in key "${key}"`
          );
        }
        walk(child, depth + 1);
      }
      return;
    }
    throw new UsageError(`${source} contains a non-JSON value`);
  };
  walk(value, 0);
}

/** Parses one YAML 1.2 mapping of JSON-compatible values with strict safety bounds. */
export function parseDashboardYaml(text: string, source: string): Record<string, unknown> {
  if (Buffer.byteLength(text, 'utf8') > MAX_DASHBOARD_INPUT_BYTES) {
    throw new UsageError(
      `${source} exceeds the ${MAX_DASHBOARD_INPUT_BYTES}-byte dashboard input limit`
    );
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
    throw new UsageError(`${source} is not valid YAML: ${doc.errors[0]!.message.split('\n')[0]}`);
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
    value = doc.toJS({ maxAliasCount: MAX_DASHBOARD_ALIASES });
  } catch (exc) {
    throw new UsageError(
      `${source} cannot be expanded: ${exc instanceof Error ? exc.message : String(exc)}`
    );
  }
  if (!isPlainObject(value)) {
    throw new UsageError(`${source} must contain a YAML mapping, not a scalar or list`);
  }
  validateJsonValue(value, source, true);
  return value;
}

export async function readDashboardFile(
  context: HactlContext,
  path: string
): Promise<Record<string, unknown>> {
  const { source, text } = await readBoundedText(context, path);
  return parseDashboardYaml(text, source);
}

export type JsonPatchOp =
  | { readonly op: 'add'; readonly path: string; readonly value: unknown }
  | { readonly op: 'remove'; readonly path: string }
  | { readonly op: 'replace'; readonly path: string; readonly value: unknown }
  | { readonly op: 'move'; readonly from: string; readonly path: string }
  | { readonly op: 'copy'; readonly from: string; readonly path: string }
  | { readonly op: 'test'; readonly path: string; readonly value: unknown };

const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);

function parsePointer(pointer: string, label: string): string[] {
  if (pointer === '') {
    return [];
  }
  if (!pointer.startsWith('/')) {
    throw new UsageError(`${label} "${pointer}" must be empty or start with "/"`);
  }
  const rawTokens = pointer.slice(1).split('/');
  return rawTokens.map((token) => {
    if (/~(?![01])/.test(token)) {
      throw new UsageError(`${label} "${pointer}" has an invalid "~" escape`);
    }
    return token.replace(/~1/g, '/').replace(/~0/g, '~');
  });
}

function isProperPrefix(prefix: readonly string[], target: readonly string[]): boolean {
  return (
    prefix.length < target.length && prefix.every((segment, index) => target[index] === segment)
  );
}

/** Parses and validates an RFC 6902 JSON Patch array before connecting to HA. */
export function parseDashboardPatch(text: string, source: string): JsonPatchOp[] {
  if (Buffer.byteLength(text, 'utf8') > MAX_DASHBOARD_INPUT_BYTES) {
    throw new UsageError(
      `${source} exceeds the ${MAX_DASHBOARD_INPUT_BYTES}-byte dashboard input limit`
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new UsageError(
      `${source} is not valid JSON; --patch expects an RFC 6902 JSON Patch array`
    );
  }
  const doc = parseDocument(text, { schema: 'json', strict: true, uniqueKeys: true });
  if (doc.errors.length > 0) {
    throw new UsageError(`${source} is invalid JSON Patch: ${doc.errors[0]!.message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new UsageError(`${source} must be a JSON array of RFC 6902 patch operations`);
  }
  if (parsed.length > MAX_DASHBOARD_PATCH_OPS) {
    throw new UsageError(
      `${source} has ${parsed.length} patch operations, exceeding the limit of ${MAX_DASHBOARD_PATCH_OPS}`
    );
  }
  const ops: JsonPatchOp[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const entry = parsed[i];
    const at = `${source} operation ${i}`;
    if (!isPlainObject(entry)) {
      throw new UsageError(`${at} must be a JSON object`);
    }
    const { op, path, from } = entry;
    if (typeof op !== 'string') {
      throw new UsageError(`${at} is missing a string "op"`);
    }
    if (typeof path !== 'string') {
      throw new UsageError(`${at} is missing a string "path"`);
    }
    const pathTokens = parsePointer(path, `${at} path`);
    if (pathTokens.some((segment) => forbiddenKeys.has(segment))) {
      throw new UsageError(`${at} path "${path}" uses a disallowed key`);
    }
    switch (op) {
      case 'add':
      case 'replace':
      case 'test': {
        if (!Object.hasOwn(entry, 'value')) {
          throw new UsageError(`${at} ("${op}") requires a "value" field`);
        }
        validateJsonValue(entry['value'], at, true);
        ops.push({ op, path, value: entry['value'] });
        break;
      }
      case 'remove': {
        ops.push({ op, path });
        break;
      }
      case 'move':
      case 'copy': {
        if (typeof from !== 'string') {
          throw new UsageError(`${at} ("${op}") requires a string "from" field`);
        }
        const fromTokens = parsePointer(from, `${at} from`);
        if (fromTokens.some((segment) => forbiddenKeys.has(segment))) {
          throw new UsageError(`${at} from "${from}" uses a disallowed key`);
        }
        if (op === 'move' && isProperPrefix(fromTokens, pathTokens)) {
          throw new UsageError(`${at} cannot move "${from}" into its own child "${path}"`);
        }
        ops.push({ op, from, path });
        break;
      }
      default:
        throw new UsageError(
          `${at} has unknown op "${op}"; expected add, remove, replace, move, copy or test`
        );
    }
  }
  return ops;
}

export async function readDashboardPatch(
  context: HactlContext,
  path: string
): Promise<JsonPatchOp[]> {
  const { source, text } = await readBoundedText(context, path);
  return parseDashboardPatch(text, source);
}

const arrayIndex = /^(?:0|[1-9]\d*)$/;

function parseArrayIndex(token: string, length: number, allowEnd: boolean, at: string): number {
  if (allowEnd && token === '-') {
    return length;
  }
  if (!arrayIndex.test(token)) {
    throw new UsageError(`${at}: "${token}" is not a valid array index`);
  }
  const index = Number(token);
  const max = allowEnd ? length : length - 1;
  if (!Number.isSafeInteger(index) || index < 0 || index > max) {
    throw new UsageError(`${at}: array index ${token} is out of bounds`);
  }
  return index;
}

function resolveParent(
  root: unknown,
  tokens: readonly string[],
  at: string
): { readonly parent: Record<string, unknown> | unknown[]; readonly key: string } {
  let cursor: unknown = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i]!;
    if (Array.isArray(cursor)) {
      const idx = parseArrayIndex(token, cursor.length, false, at);
      cursor = cursor[idx];
    } else if (isPlainObject(cursor)) {
      if (!Object.hasOwn(cursor, token)) {
        throw new UsageError(`${at}: parent path segment "${token}" does not exist`);
      }
      cursor = cursor[token];
    } else {
      throw new UsageError(`${at}: cannot traverse through a non-container value`);
    }
  }
  if (!Array.isArray(cursor) && !isPlainObject(cursor)) {
    throw new UsageError(`${at}: target parent is not an object or array`);
  }
  return { parent: cursor, key: tokens[tokens.length - 1]! };
}

function getAt(root: unknown, tokens: readonly string[], at: string): unknown {
  if (tokens.length === 0) {
    return root;
  }
  const { parent, key } = resolveParent(root, tokens, at);
  if (Array.isArray(parent)) {
    return parent[parseArrayIndex(key, parent.length, false, at)];
  }
  if (!Object.hasOwn(parent, key)) {
    throw new UsageError(`${at}: target "${key}" does not exist`);
  }
  return parent[key];
}

function removeAt(root: unknown, tokens: readonly string[], at: string): unknown {
  if (tokens.length === 0) {
    throw new UsageError(`${at}: cannot remove the root dashboard object`);
  }
  const { parent, key } = resolveParent(root, tokens, at);
  if (Array.isArray(parent)) {
    const idx = parseArrayIndex(key, parent.length, false, at);
    return parent.splice(idx, 1)[0];
  }
  if (!Object.hasOwn(parent, key)) {
    throw new UsageError(`${at}: target "${key}" does not exist`);
  }
  const previous = parent[key];
  delete parent[key];
  return previous;
}

function addAt(root: unknown, tokens: readonly string[], value: unknown, at: string): unknown {
  const cloned = structuredClone(value);
  if (tokens.length === 0) {
    return cloned;
  }
  const { parent, key } = resolveParent(root, tokens, at);
  if (Array.isArray(parent)) {
    const idx = parseArrayIndex(key, parent.length, true, at);
    parent.splice(idx, 0, cloned);
  } else {
    parent[key] = cloned;
  }
  return root;
}

function replaceAt(root: unknown, tokens: readonly string[], value: unknown, at: string): unknown {
  const cloned = structuredClone(value);
  if (tokens.length === 0) {
    return cloned;
  }
  const { parent, key } = resolveParent(root, tokens, at);
  if (Array.isArray(parent)) {
    const idx = parseArrayIndex(key, parent.length, false, at);
    parent[idx] = cloned;
  } else {
    if (!Object.hasOwn(parent, key)) {
      throw new UsageError(`${at}: target "${key}" does not exist`);
    }
    parent[key] = cloned;
  }
  return root;
}

/** Applies a validated RFC 6902 patch in memory to a live dashboard object and checks the result. */
export function applyDashboardPatch(
  liveBody: Readonly<Record<string, unknown>>,
  ops: readonly JsonPatchOp[]
): Record<string, unknown> {
  let doc: unknown = structuredClone(liveBody);
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    const at = `patch operation ${i} (${op.op} ${op.path})`;
    const pathTokens = parsePointer(op.path, at);
    switch (op.op) {
      case 'add':
        doc = addAt(doc, pathTokens, op.value, at);
        break;
      case 'remove':
        removeAt(doc, pathTokens, at);
        break;
      case 'replace':
        doc = replaceAt(doc, pathTokens, op.value, at);
        break;
      case 'move': {
        const fromTokens = parsePointer(op.from, at);
        if (op.from === op.path) {
          getAt(doc, fromTokens, at);
        } else {
          const moved = removeAt(doc, fromTokens, at);
          doc = addAt(doc, pathTokens, moved, at);
        }
        break;
      }
      case 'copy': {
        const fromTokens = parsePointer(op.from, at);
        const copied = getAt(doc, fromTokens, at);
        doc = addAt(doc, pathTokens, copied, at);
        break;
      }
      case 'test': {
        const actual = getAt(doc, pathTokens, at);
        if (!isDeepStrictEqual(actual, op.value)) {
          throw new UsageError(`${at}: test value did not match`);
        }
        break;
      }
    }
  }
  if (!isPlainObject(doc)) {
    throw new UsageError('patched dashboard body must be a mapping (object)');
  }
  validateJsonValue(doc, 'patched dashboard body', true);
  return doc;
}
