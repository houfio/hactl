import type { KindAdapter } from './apply.ts';
import { rejectYamlCollision } from './commands/config-refs.ts';
import {
  comparableConfigs,
  configDiff,
  configHash,
  fetchConfig,
  persistEditorConfig,
  referencesOf,
  sameConfig,
  type ConfigKind
} from './config-store.ts';
import { NotFoundError } from './errors.ts';
import { compact } from './resources.ts';

const plural: Record<ConfigKind, string> = {
  automation: 'automations',
  script: 'scripts',
  scene: 'scenes'
};

/** The apply adapter for HA editor-managed configs: automation, script and scene. */
export const editorApplyAdapter = (kind: ConfigKind): KindAdapter => ({
  kind,
  input: 'file',
  canCreate: true,
  canDelete: true,
  session: 'always',

  checkId() {},

  async readLive({ context, active }, id) {
    const config = await fetchConfig(context.fetch, active, kind, id);
    if (config === null) {
      return { absent: true };
    }
    return { absent: false, form: config, hash: configHash(config) };
  },

  async prepare(_env, _id, input) {
    return { form: input, write: input, refs: referencesOf(input) };
  },

  async check({ session }, id, operation) {
    if (operation === 'create') {
      await rejectYamlCollision(session!, kind, id);
    }
  },

  async write({ context, active }, id, desired) {
    const back = await persistEditorConfig(
      context.fetch,
      active,
      kind,
      id,
      desired === undefined ? { delete: true } : { body: desired.write },
      async () => fetchConfig(context.fetch, active, kind, id)
    );
    return {
      back: back === null ? { absent: true } : { absent: false, form: back, hash: configHash(back) }
    };
  },

  same: (liveForm, desiredForm) => sameConfig(kind, liveForm, desiredForm),

  diffForms(liveForm, desiredForm) {
    const [live, desired] = comparableConfigs(kind, liveForm, desiredForm);
    return configDiff(live, desired).map((entry) =>
      compact({ path: entry.path, live: entry.before, local: entry.after })
    );
  },

  absentError: (id) =>
    new NotFoundError(
      `${kind} "${id}" does not exist`,
      `Run \`hactl get ${plural[kind]}\` to find a config ID.`
    )
});
