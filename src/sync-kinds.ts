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
  requireShareablePath,
  requireShareableText,
  type ComponentManifest,
  type PresentManifest
} from './components.ts';
import {
  comparableConfigs,
  configDiff,
  configHash,
  isConfigKind,
  readEditorConfig,
  referencesOf,
  type Reference
} from './config-store.ts';
import type { HactlContext } from './context.ts';
import { parseDashboardYaml } from './dashboard-body.ts';
import {
  assertNotRecoveryMode,
  dashboardReferencesOf,
  findDashboard,
  readDashboardBody
} from './dashboards.ts';
import { ConfigError, ConflictError, HaError } from './errors.ts';
import {
  hasRedactionPlaceholder,
  hideEditorServiceCodes,
  redactData,
  redactText
} from './redact.ts';
import type { Secret } from './secret.ts';
import { save } from './state-files.ts';
import { enrollmentPath, type Enrollment, type Operation } from './sync-state.ts';
import type { Body, Entry, Fingerprint, Resource, Workspace } from './sync-workspace.ts';
import { openHa, type HaSession } from './ws.ts';

export type KindFamily = 'editor' | 'dashboard' | 'component';

export const kindFamily = (ref: Resource): KindFamily =>
  ref.kind === 'dashboard' ? 'dashboard' : ref.kind === 'custom-component' ? 'component' : 'editor';

export type Desired =
  | { readonly type: 'absent' }
  | { readonly type: 'body'; readonly body: Body }
  | {
      readonly type: 'tree';
      readonly manifest: PresentManifest;
      readonly files: ReadonlyMap<string, Buffer>;
    };

export function desiredOf(workspace: Workspace, entry: Entry): Desired {
  if ('delete' in entry) return { type: 'absent' };
  if ('dir' in entry) {
    const captured = workspace.dirs.get(entry.dir)!;
    return { type: 'tree', manifest: captured.manifest, files: captured.files };
  }
  return { type: 'body', body: workspace.files.get(entry.file)!.body };
}

export function normalized({ kind, id }: Resource, body: Body): unknown {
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

export function semanticOf(ref: Resource, desired: Desired): Fingerprint {
  if (desired.type === 'absent') return null;
  if (desired.type === 'tree') return desired.manifest.hash;
  return ref.kind === 'dashboard'
    ? configHash(desired.body)
    : configHash(normalized(ref, desired.body));
}

export type Live =
  | {
      readonly state: 'present';
      readonly body: Body | PresentManifest;
      readonly hash: string;
      readonly semantic: string;
    }
  | { readonly state: 'absent'; readonly body: null; readonly hash: null; readonly semantic: null }
  | { readonly state: 'unavailable'; readonly error: unknown };

/** Per-invocation live IO: one lazily opened WS session, the SSH runners, and the enrollment. */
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
  'the config route changed since enrollment; re-enroll with `hactl sync enroll <context> <url> --replace`';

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
    if (kindFamily(ref) === 'dashboard') {
      const session = await io.session();
      await assertNotRecoveryMode(session, active.token);
      const dashboard = await findDashboard(session, active.token, ref.id);
      if (dashboard.mode !== 'storage') {
        throw new HaError(
          `dashboard "${ref.id}" is in ${dashboard.mode} mode and has no stored body`
        );
      }
      const read = await readDashboardBody(session, active.token, dashboard, false);
      if (read.absent) {
        return { state: 'absent', body: null, hash: null, semantic: null };
      }
      if (typeof read.body === 'string' || read.body === null || Array.isArray(read.body)) {
        throw new HaError(`dashboard "${ref.id}" returned a non-mapping body`);
      }
      return {
        state: 'present',
        body: read.body as Body,
        hash: read.hash,
        semantic: configHash(read.body)
      };
    }
    const scope = componentScope(active.context, ref.id);
    await checkComponentRoute(io, undefined);
    const manifest = await remoteManifest(context.ssh, scope, ref.id, active.token);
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

/** Extra plan-time blocking conditions that depend on live state, per kind. */
export function planBlocked(
  ref: Resource,
  desired: Desired,
  live: Live,
  token: Secret
): string | undefined {
  if (desired.type !== 'tree' || live.state !== 'present' || !('files' in live.body)) return;
  const omitted = diffManifests(desired.manifest, live.body as PresentManifest).omitted;
  if (omitted.length > 0) {
    return `unsupported: would remove live files: ${omitted
      .map((path) => redactText(path, token))
      .join(', ')}`;
  }
  return undefined;
}

export function reviewChanges(ref: Resource, live: Live, desired: Desired, token: Secret): unknown {
  if (desired.type === 'tree' || (live.state === 'present' && 'files' in (live.body ?? {}))) {
    const desiredManifest =
      desired.type === 'tree' ? desired.manifest : ({ absent: true } satisfies ComponentManifest);
    const liveManifest =
      live.state === 'present' && 'files' in live.body
        ? (live.body as PresentManifest)
        : ({ absent: true } satisfies ComponentManifest);
    const diff = diffManifests(desiredManifest, liveManifest);
    return {
      added: diff.added.map((path) => redactText(path, token)),
      changed: diff.changed.map((path) => redactText(path, token)),
      removed: diff.omitted.map((path) => redactText(path, token))
    };
  }
  const before =
    live.state === 'present' && !('files' in (live.body ?? {})) ? (live.body as Body) : {};
  const after = desired.type === 'body' ? desired.body : {};
  if (ref.kind === 'dashboard') {
    return configDiff(before, after, token, undefined);
  }
  return configDiff(normalized(ref, before), normalized(ref, after), token, hideEditorServiceCodes);
}

export async function validateWrite(
  io: LiveIO,
  ref: Resource,
  operation: Operation,
  desired: Desired
): Promise<Reference[]> {
  if (desired.type !== 'body') return [];
  const { body } = desired;
  if (hasRedactionPlaceholder(body)) {
    throw new ConflictError('desired body contains a redaction placeholder');
  }
  const refs = ref.kind === 'dashboard' ? dashboardReferencesOf(body) : referencesOf(body);
  if (operation !== 'create' && refs.length === 0) return [];
  const session = await io.session();
  const { token } = io.active;
  if (operation === 'create' && isConfigKind(ref.kind)) {
    await rejectYamlCollision(session, token, ref.kind, ref.id);
  }
  return refs.length === 0 ? [] : unknownRefs(refs, await liveReferences(session, token));
}

export type ExportPayload =
  | { readonly type: 'file'; readonly file: string; readonly bytes: Buffer }
  | {
      readonly type: 'dir';
      readonly dir: string;
      readonly manifest: PresentManifest;
      readonly files: Map<string, Buffer>;
    }
  | { readonly type: 'delete'; readonly file: string };

/**
 * Serializes the live state into workspace bytes. Dashboards export as YAML that must
 * re-parse to the same semantic; components export the verified tar tree.
 */
export async function exportLive(
  io: LiveIO,
  ref: Resource,
  live: Live & { readonly state: 'present' },
  file: string | undefined
): Promise<ExportPayload> {
  const { token } = io.active;
  if (kindFamily(ref) === 'component') {
    const scope = componentScope(io.active.context, ref.id);
    const entries = await fetchComponentTree(io.context.sshBytes, scope, ref.id, token);
    const tree = componentBytesManifest(entries);
    if (manifestHash(tree) !== (live.body as PresentManifest).hash) {
      throw new ConflictError(`${describeComponent(scope, ref.id)} changed during export`);
    }
    const files = new Map<string, Buffer>();
    for (const entry of entries) {
      requireShareablePath(entry.path, token);
      requireShareableText('component files', entry.bytes.toString('utf8'), token);
      files.set(entry.path, entry.bytes);
    }
    return {
      type: 'dir',
      dir: file ?? `custom_components/${ref.id}`,
      manifest: live.body as PresentManifest,
      files
    };
  }
  if (ref.kind === 'dashboard') {
    const shown = redactData(live.body, token);
    if (!isDeepStrictEqual(shown, live.body) || hasRedactionPlaceholder(live.body)) {
      throw new ConflictError(
        'shared redaction would prevent a deployable export; no local body or baseline was written',
        'Remove credentials or redaction placeholders from the HA config before exporting.'
      );
    }
    const yamlText = `${stringify(live.body)}\n`;
    const reparsed = parseDashboardYaml(yamlText, `dashboard "${ref.id}" export`);
    if (configHash(reparsed) !== configHash(live.body)) {
      throw new HaError(`dashboard "${ref.id}" could not be exported as deployable YAML`);
    }
    return {
      type: 'file',
      file: file ?? `dashboard-${ref.id}.yaml`,
      bytes: Buffer.from(yamlText, 'utf8')
    };
  }
  const shown = redactData(hideEditorServiceCodes(live.body), token);
  if (!isDeepStrictEqual(shown, live.body) || hasRedactionPlaceholder(live.body)) {
    throw new ConflictError(
      'shared redaction would prevent a deployable export; no local body or baseline was written',
      'Remove credentials or redaction placeholders from the HA config before exporting.'
    );
  }
  const body = live.body as Body;
  return {
    type: 'file',
    file: file ?? `${ref.kind}-${ref.id}.json`,
    bytes: Buffer.from(`${JSON.stringify(body, null, 2)}\n`)
  };
}
