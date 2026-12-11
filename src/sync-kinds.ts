import { isDeepStrictEqual } from 'node:util';
import { stringify } from 'yaml';
import type { ActiveContext } from './active.ts';
import { liveReferences, rejectYamlCollision, unknownRefs } from './commands/config-refs.ts';
import {
  componentBytesManifest,
  componentScope,
  describeComponent,
  diffManifests,
  manifestHash,
  fetchComponentTree,
  remoteManifest,
  type ComponentManifest,
  type PresentManifest
} from './components.ts';
import {
  comparableConfigs,
  configDiffByElement,
  configHash,
  isConfigKind,
  readEditorConfig,
  referencesOf,
  referencesOfDashboard,
  type Reference
} from './config-store.ts';
import type { HactlContext } from './context.ts';
import { dashboardAdapter, type DashboardData, type DashboardMeta } from './dashboards.ts';
import { ConfigError, ConflictError, HaError } from './errors.ts';
import { helperAdapter, normalizeHelper, parseHelperId } from './helpers.ts';
import { parseYamlMapping } from './input.ts';
import { scrubBytes, scrubText } from './secret.ts';
import { jsonBytes, save } from './state-files.ts';
import type { StorageAdapter, StoredItem } from './storage-items.ts';
import { enrollmentPath, type Enrollment, type Operation } from './sync-state.ts';
import type { Body, Entry, Fingerprint, Resource, Workspace } from './sync-workspace.ts';
import { isObject } from './util.ts';
import { openHa, type HaSession } from './ws.ts';

export type KindFamily = 'editor' | 'storage' | 'component';

export const kindFamily = (ref: Resource): KindFamily =>
  ref.kind === 'custom-component' ? 'component' : isConfigKind(ref.kind) ? 'editor' : 'storage';

export const storageAdapterOf = (ref: Resource): StorageAdapter | undefined =>
  ref.kind === 'dashboard' ? dashboardAdapter : ref.kind === 'helper' ? helperAdapter : undefined;

export type Desired =
  | { readonly type: 'absent' }
  | { readonly type: 'body'; readonly body: Body; readonly meta?: DashboardMeta }
  | {
      readonly type: 'tree';
      readonly manifest: PresentManifest;
      readonly files: ReadonlyMap<string, Buffer>;
    };

export function desiredOf(workspace: Workspace, entry: Entry): Desired {
  if ('dir' in entry) {
    const captured = workspace.dirs.get(entry.dir)!;
    return { type: 'tree', manifest: captured.manifest, files: captured.files };
  }
  return {
    type: 'body',
    body: workspace.files.get(entry.file)!.body,
    ...('meta' in entry && entry.meta !== undefined ? { meta: entry.meta } : {})
  };
}

function normalized({ kind, id }: Resource, body: Body): unknown {
  const input = { ...body };
  if (kind !== 'script' && Object.hasOwn(input, 'id')) {
    if (input['id'] !== id) throw new ConfigError('editor body ID does not match its sync entry');
    delete input['id'];
  }
  if (kind === 'automation') {
    for (const key of ['trigger', 'condition', 'action']) {
      if (Object.hasOwn(input, key) && Object.hasOwn(input, `${key}s`)) {
        throw new ConfigError(`automation body cannot contain both "${key}" and "${key}s"`);
      }
    }
  }
  if (!isConfigKind(kind)) return input;
  return comparableConfigs(kind, {}, input)[1];
}

export function storageDesired(ref: Resource, desired: Desired): unknown {
  if (desired.type !== 'body') return undefined;
  if (ref.kind === 'dashboard') return { meta: desired.meta!, body: desired.body };
  if (ref.kind === 'helper') {
    const target = parseHelperId(ref.id)!;
    return normalizeHelper(target.domain, target.itemId, desired.body);
  }
  return undefined;
}

export function semanticOf(ref: Resource, desired: Desired): Fingerprint {
  if (desired.type === 'absent') return null;
  if (desired.type === 'tree') return desired.manifest.hash;
  return kindFamily(ref) === 'storage'
    ? configHash(storageDesired(ref, desired))
    : configHash(normalized(ref, desired.body));
}

export type Live =
  | {
      readonly state: 'present';
      readonly body: Body | PresentManifest;
      readonly hash: string;
      readonly semantic: string;
      readonly item?: StoredItem;
    }
  | { readonly state: 'absent'; readonly body: null; readonly hash: null; readonly semantic: null }
  | { readonly state: 'unavailable'; readonly error: unknown };

export interface LiveIO {
  readonly context: HactlContext;
  readonly active: ActiveContext;
  readonly folder: string;
  readonly enrollment: Enrollment;
  readonly session: () => Promise<HaSession>;
  readonly close: () => void;
}

export function liveIO(
  context: HactlContext,
  active: ActiveContext,
  folder: string,
  enrollment: Enrollment
): LiveIO {
  let session: HaSession | undefined;
  return {
    context,
    active,
    folder,
    enrollment,
    session: async () => (session ??= await openHa(context.connect, active)),
    close: () => session?.close()
  };
}

const changedRoute =
  'the config route changed since enrollment. Re-enroll with `hactl sync enroll <context> <url> --replace`';

/** The enrolled SSH target and container must still match; the resolved /config root pins on first use. */
async function checkComponentRoute(io: LiveIO, root: string | undefined): Promise<void> {
  const route = io.enrollment.route;
  const currentSsh = io.active.context.ssh ?? null;
  if (
    route === undefined ||
    route.ssh !== currentSsh ||
    !isDeepStrictEqual(route.install, io.active.context.install)
  ) {
    throw new ConflictError(changedRoute);
  }
  if (root === undefined) return;
  if (route.configRoot === undefined) {
    route.configRoot = root;
    await save(enrollmentPath(io.folder, io.enrollment.root), io.enrollment);
  } else if (route.configRoot !== root) {
    throw new ConflictError(changedRoute);
  }
}

export async function readLive(io: LiveIO, ref: Resource): Promise<Live> {
  const { context, active } = io;
  try {
    if (isConfigKind(ref.kind)) {
      const body = await readEditorConfig(context.fetch, active, ref.kind, ref.id);
      return body === null
        ? { state: 'absent', body: null, hash: null, semantic: null }
        : {
            state: 'present',
            body,
            hash: configHash(body),
            semantic: semanticOf(ref, { type: 'body', body })!
          };
    }
    const adapter = storageAdapterOf(ref);
    if (adapter !== undefined) {
      const read = await adapter.inspect(await io.session(), ref.id);
      if (read.absent) {
        return { state: 'absent', body: null, hash: null, semantic: null };
      }
      if (read.readOnly !== undefined || read.item === undefined) {
        throw new HaError(`${ref.kind} "${ref.id}" is ${read.readOnly ?? 'unreadable'}`);
      }
      return {
        state: 'present',
        body: read.item.data as Body,
        hash: read.item.hash,
        semantic: read.item.hash,
        item: read.item
      };
    }
    const scope = componentScope(active.context);
    await checkComponentRoute(io, undefined);
    const manifest = await remoteManifest(context.ssh, scope, ref.id);
    await checkComponentRoute(io, manifest.root);
    return manifest.absent
      ? { state: 'absent', body: null, hash: null, semantic: null }
      : {
          state: 'present',
          body: manifest,
          hash: manifest.hash,
          semantic: manifest.hash
        };
  } catch (error) {
    return { state: 'unavailable', error };
  }
}

export function reviewChanges(ref: Resource, live: Live, desired: Desired): unknown {
  if (desired.type === 'tree' || (live.state === 'present' && 'files' in (live.body ?? {}))) {
    const desiredManifest =
      desired.type === 'tree' ? desired.manifest : ({ absent: true } satisfies ComponentManifest);
    const liveManifest =
      live.state === 'present' && 'files' in live.body
        ? (live.body as PresentManifest)
        : ({ absent: true } satisfies ComponentManifest);
    const diff = diffManifests(desiredManifest, liveManifest);
    return {
      added: diff.added,
      changed: diff.changed,
      removed: diff.omitted
    };
  }
  const before =
    live.state === 'present' && !('files' in (live.body ?? {})) ? (live.body as Body) : {};
  // In a review the diff sides are named for what they hold, not for direction of travel.
  const sides = (entries: ReturnType<typeof configDiffByElement>) =>
    entries.map((entry) => {
      if (entry.change === 'inserted') {
        return { path: entry.path, change: 'inserted', local: entry.after };
      }
      if (entry.change === 'removed') {
        return { livePath: entry.livePath, change: 'removed', live: entry.before };
      }
      if (entry.change === 'moved') {
        return { path: entry.path, livePath: entry.livePath, change: 'moved' };
      }
      return {
        path: entry.path,
        ...(Object.hasOwn(entry, 'before') ? { live: entry.before } : {}),
        ...(Object.hasOwn(entry, 'after') ? { local: entry.after } : {}),
        ...(entry.livePath === undefined ? {} : { livePath: entry.livePath })
      };
    });
  if (storageAdapterOf(ref) !== undefined) {
    const after = desired.type === 'body' ? (storageDesired(ref, desired) as Body) : {};
    return sides(configDiffByElement(before, after));
  }
  const after = desired.type === 'body' ? desired.body : {};
  return sides(configDiffByElement(normalized(ref, before), normalized(ref, after)));
}

export async function validateWrite(
  io: LiveIO,
  ref: Resource,
  operation: Operation,
  desired: Desired
): Promise<Reference[]> {
  if (desired.type !== 'body') return [];
  const { body } = desired;
  const refs = ref.kind === 'dashboard' ? referencesOfDashboard(body) : referencesOf(body);
  if (operation !== 'create' && refs.length === 0) return [];
  const session = await io.session();
  if (operation === 'create' && isConfigKind(ref.kind)) {
    await rejectYamlCollision(session, ref.kind, ref.id);
  }
  const adapter = storageAdapterOf(ref);
  if (operation === 'create' && adapter !== undefined) {
    await adapter.checkCollision(session, ref.id);
  }
  return refs.length === 0 ? [] : unknownRefs(refs, await liveReferences(session));
}

export type ExportPayload =
  | {
      readonly type: 'file';
      readonly file: string;
      readonly bytes: Buffer;
      readonly body: Body;
      readonly meta?: DashboardMeta;
    }
  | {
      readonly type: 'dir';
      readonly dir: string;
      readonly manifest: PresentManifest;
      readonly files: Map<string, Buffer>;
    };

/** Serializes live state into workspace bytes; dashboard YAML must re-parse to the same semantic. */
export async function exportLive(
  io: LiveIO,
  ref: Resource,
  live: Live & { readonly state: 'present' },
  file: string | undefined
): Promise<ExportPayload> {
  const { token } = io.active;
  if (kindFamily(ref) === 'component') {
    const scope = componentScope(io.active.context);
    const entries = await fetchComponentTree(io.context.ssh, scope, ref.id);
    const tree = componentBytesManifest(entries);
    if (manifestHash(tree) !== (live.body as PresentManifest).hash) {
      throw new ConflictError(`${describeComponent(scope, ref.id)} changed during export`);
    }
    const files = new Map<string, Buffer>();
    for (const entry of entries) {
      files.set(entry.path, scrubBytes(entry.bytes, token));
    }
    // The written manifest describes the scrubbed files, so the export verifies.
    const written = componentBytesManifest(
      [...files.entries()].map(([path, bytes]) => ({ path, bytes }))
    );
    return {
      type: 'dir',
      dir: file ?? `custom_components/${ref.id}`,
      manifest: { absent: false, hash: manifestHash(written), files: written },
      files
    };
  }
  if (ref.kind === 'dashboard') {
    const data = live.body as unknown as DashboardData;
    // A listed dashboard without a body exports {} so the entry plans its first save.
    const body = data.body === null ? {} : data.body;
    if (!isObject(body)) {
      throw new ConflictError(`dashboard "${ref.id}" has no mapping body to export`);
    }
    const yamlText = `${stringify(body)}\n`;
    const reparsed = parseYamlMapping(yamlText, `dashboard "${ref.id}" export`);
    if (configHash(reparsed) !== configHash(body)) {
      throw new HaError(`dashboard "${ref.id}" could not be exported as deployable YAML`);
    }
    return {
      type: 'file',
      file: file ?? `dashboard-${ref.id}.yaml`,
      bytes: Buffer.from(scrubText(yamlText, token), 'utf8'),
      body: reparsed as Body,
      meta: data.meta
    };
  }
  const body = live.body as Body;
  return {
    type: 'file',
    file: file ?? `${ref.kind}-${ref.id}.json`,
    bytes: scrubBytes(jsonBytes(body), token),
    body
  };
}
