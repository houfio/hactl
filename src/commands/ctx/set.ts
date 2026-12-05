import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import {
  contextDefinition,
  findContext,
  loadContexts,
  saveContexts,
  type ContextDefinition
} from '../../contexts.ts';
import { contextEntry, tokenState } from '../../entry.ts';
import { UsageError } from '../../errors.ts';
import { configFolder } from '../../paths.ts';
import { loadSelection } from '../../settings.ts';
import { contextNameParameter } from '../flags.ts';

interface SetFlags {
  readonly url?: string;
  readonly install?: 'haos' | 'docker';
  readonly container?: string;
  readonly ssh?: string;
  readonly noSsh?: boolean;
}

const text = (brief: string, placeholder: string) =>
  ({ kind: 'parsed', parse: String, optional: true, brief, placeholder }) as const;

function buildInstall(
  flags: SetFlags,
  existing: ContextDefinition | undefined
): ContextDefinition['install'] {
  const kind = flags.install ?? existing?.install.type;
  if (kind === 'haos') {
    if (flags.container !== undefined) {
      throw new UsageError('--container only applies to docker contexts');
    }
    return { type: 'haos' };
  }
  const container =
    flags.container ??
    (existing?.install.type === 'docker' ? existing.install.container : undefined);
  if (container === undefined) {
    throw new UsageError('docker contexts require --container');
  }
  return { type: 'docker', container };
}

export const setCommand = buildCommand<SetFlags, [string], HactlContext>({
  docs: {
    brief:
      'Create a context, or update the given fields of an existing one (does not switch to it)',
    fullDescription: `Create a context, or update the given fields of an existing one (does not switch to it)

Creating requires --url and --install, and --container for docker. Updating changes only
the flags given. Context names use lowercase letters, digits and dashes, but cannot
start with a dash.
--url must be an HTTP or HTTPS base URL, optionally with a path, but without credentials,
a query, or a fragment.
Use --no-ssh to remove an existing SSH target; it cannot be combined with --ssh.
Prints the context as JSON. If the token is missing, prints a hint on standard error.
Store the token with \`hactl ctx token-set <name>\` and select it with \`hactl ctx use <name>\`.
For a headless run, set HACTL_CONTEXT and HACTL_TOKEN instead.

  hactl ctx set home --url https://ha.example.ts.net --install haos --ssh root@ha.local
  hactl ctx set lab --url http://server:8123 --install docker --container homeassistant`
  },
  parameters: {
    flags: {
      url: text('Home Assistant base URL', 'url'),
      install: { kind: 'enum', values: ['haos', 'docker'], optional: true, brief: 'Install type' },
      container: text('Home Assistant container name (docker only, required there)', 'name'),
      ssh: text('Optional target for SSH verification, e.g. user@host', 'target'),
      noSsh: { kind: 'boolean', optional: true, brief: 'Remove the SSH target' }
    },
    positional: {
      kind: 'tuple',
      parameters: [contextNameParameter]
    }
  },
  async func(flags, name) {
    const folder = configFolder(this.env, this.homedir);
    const contexts = await loadContexts(folder);
    const existing = findContext(contexts, name);

    if (existing === undefined) {
      const missing = [
        flags.url === undefined ? '--url' : undefined,
        flags.install === undefined ? '--install' : undefined
      ].filter((flag) => flag !== undefined);
      if (missing.length > 0) {
        throw new UsageError(`creating context "${name}" requires ${missing.join(' and ')}`);
      }
    }
    if (flags.noSsh === true && flags.ssh !== undefined) {
      throw new UsageError('--ssh and --no-ssh cannot be combined');
    }

    const ssh = flags.noSsh === true ? undefined : (flags.ssh ?? existing?.ssh);
    const definition = contextDefinition({
      name,
      url: flags.url ?? existing?.url,
      install: buildInstall(flags, existing),
      ...(ssh === undefined ? {} : { ssh })
    });
    if (definition instanceof type.errors) {
      throw new UsageError(`invalid context "${name}": ${definition.summary}`);
    }

    const selection = await loadSelection(this);
    await saveContexts(
      folder,
      existing === undefined
        ? [...contexts, definition]
        : contexts.map((context) => (context.name === name ? definition : context))
    );

    const entry = contextEntry(definition, {
      selection,
      token: await tokenState(this.keychain, this.env, name)
    });
    printJson(this, entry);
    if (entry.token === 'missing') {
      this.process.stderr.write(`hint: Store a token with \`hactl ctx token-set ${name}\`.\n`);
    }
  }
});
