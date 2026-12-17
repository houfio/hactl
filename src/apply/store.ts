import { isDeepStrictEqual } from 'node:util';
import { compact, isObject, sha256 } from '../core/util.ts';

const canonicalize = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonicalize)
    : isObject(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonicalize(value[key])])
        )
      : value;

/** SHA-256 hex of the config's canonical JSON: recursively sorted keys, so order never matters. */
export function configHash(config: unknown): string {
  return sha256(JSON.stringify(canonicalize(config)));
}

export interface Reference {
  readonly path: string;
  /** A kind name (`entity`, `area`, …), from the kinds' `reference.keys`. */
  readonly kind: string;
  readonly fallback?: string;
  readonly id: string;
}

interface ParentField {
  owner: Record<string, unknown>;
  key: string;
}

/** Which kind a config key's values reference and which values count as its IDs. */
export interface ReferenceRule {
  readonly kind: string;
  readonly accepts: (id: string) => boolean;
  target?(
    id: string,
    owner: Record<string, unknown>,
    parent?: ParentField
  ): Pick<Reference, 'kind' | 'fallback'> | undefined;
}

const template = /\{\{|\{%/;

/** Every literal reference in a config; Jinja templates are skipped. `rules` comes from the kinds' `reference` declarations. */
export function referencesOf(
  config: unknown,
  rules: Readonly<Record<string, ReferenceRule>>,
  path = ''
): Reference[] {
  const refs: Reference[] = [];
  const walk = (value: unknown, at: string, parent?: ParentField): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${at}[${index}]`, parent));
      return;
    }
    if (!isObject(value)) {
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      const here = at === '' ? key : `${at}.${key}`;
      const rule = Object.hasOwn(rules, key) ? rules[key] : undefined;
      if (rule !== undefined) {
        const list = Array.isArray(item);
        for (const [index, id] of (list ? item : [item]).entries()) {
          if (typeof id !== 'string' || template.test(id) || !rule.accepts(id)) continue;
          const target = rule.target?.(id, value, parent) ?? { kind: rule.kind };
          refs.push({ path: list ? `${here}[${index}]` : here, ...target, id });
        }
      }
      walk(item, here, { owner: value, key });
    }
  };
  walk(config, path);
  return refs;
}

interface DiffEntry {
  readonly path: string;
  readonly before?: unknown;
  readonly after?: unknown;
}

/** Paths of added, removed and changed values between two configs. */
function configDiff(
  before: unknown,
  after: unknown,
  project?: (value: unknown) => unknown
): DiffEntry[] {
  const walk = (
    previous: unknown,
    next: unknown,
    shownPrevious: unknown,
    shownNext: unknown,
    path: string
  ): DiffEntry[] => {
    if (isDeepStrictEqual(previous, next)) {
      return [];
    }
    if (isObject(shownPrevious) && isObject(shownNext) && isObject(previous) && isObject(next)) {
      return [...new Set([...Object.keys(shownPrevious), ...Object.keys(shownNext)])].flatMap(
        (key) =>
          walk(
            previous[key],
            next[key],
            shownPrevious[key],
            shownNext[key],
            path === '' ? key : `${path}.${key}`
          )
      );
    }
    if (
      Array.isArray(shownPrevious) &&
      Array.isArray(shownNext) &&
      Array.isArray(previous) &&
      Array.isArray(next)
    ) {
      return Array.from({ length: Math.max(shownPrevious.length, shownNext.length) }, (_, index) =>
        walk(
          previous[index],
          next[index],
          shownPrevious[index],
          shownNext[index],
          `${path}[${index}]`
        )
      ).flat();
    }
    return [
      {
        path,
        ...(shownPrevious === undefined ? {} : { before: shownPrevious }),
        ...(shownNext === undefined ? {} : { after: shownNext })
      }
    ];
  };
  return walk(
    before,
    after,
    project === undefined ? before : project(before),
    project === undefined ? after : project(after),
    ''
  );
}

/** File-form differences with `live`/`local` values, used by the default diff and verify. */
export function formDiff(
  liveForm: unknown,
  desiredForm: unknown
): { path: string; live?: unknown; local?: unknown }[] {
  return configDiff(liveForm, desiredForm).map((entry) =>
    compact({ path: entry.path, live: entry.before, local: entry.after })
  );
}
