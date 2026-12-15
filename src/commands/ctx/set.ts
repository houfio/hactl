import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import type { HactlContext } from '../../cli/context.ts';
import { printJson } from '../../cli/context.ts';
import { contextNameParameter } from '../../cli/flags.ts';
import { page } from '../../cli/page.ts';
import { UsageError } from '../../core/errors.ts';
import {
  contextDefinition,
  findContext,
  loadContexts,
  saveContexts,
  type ContextDefinition
} from '../../local/contexts.ts';
import { contextEntry, tokenState } from '../../local/entry.ts';
import { configFolder } from '../../local/paths.ts';
import { loadSelection } from '../../local/settings.ts';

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
    brief: 'Create or update a context',
    fullDescription: page({
      notice: `Saves a local profile. Select it with hactl ctx use, then run hactl ctx verify.`,
      examples: [
        `hactl ctx set home --url https://ha.example.com --install haos`,
        `hactl ctx set lab --url http://ha.example.com --install docker --container ha`
      ],
      details: `Creating requires --url and --install: haos for Home Assistant OS, docker for Home
Assistant Container. A docker context needs --container unless one is saved. Updating
keeps values you do not supply, except switching to haos drops the container name.
The command does not select the context or verify its connection.

Context names start with a lowercase letter or digit and can also contain dashes.
--url must be an HTTP or HTTPS base URL, optionally with a path, but without
credentials, a query or a fragment. --no-ssh removes the SSH target and cannot be
combined with --ssh.

Prints the saved context as JSON (see \`hactl ctx list --help\` for its fields). A
missing token adds a hint on standard error. Store the token with \`hactl ctx token-set\`
and select the context with \`hactl ctx use\`. For a headless run set HACTL_CONTEXT
and HACTL_TOKEN instead.`
    })
  },
  parameters: {
    flags: {
      url: text('Home Assistant base URL', 'url'),
      install: { kind: 'enum', values: ['haos', 'docker'], optional: true, brief: 'Install type' },
      container: text('Container name for docker, required if none is saved', 'name'),
      ssh: text('SSH target for verification, e.g. operator@ha.example.com', 'target'),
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
