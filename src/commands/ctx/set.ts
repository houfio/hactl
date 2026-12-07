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
import { redactText } from '../../redact.ts';
import { loadSelection } from '../../settings.ts';
import { contextNameParameter } from '../flags.ts';

interface SetFlags {
  readonly url?: string;
  readonly install?: 'haos' | 'docker';
  readonly container?: string;
  readonly ssh?: string;
  readonly noSsh?: boolean;
  readonly component?: string[];
  readonly noComponents?: boolean;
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
    fullDescription: `Create or update a context

Creating requires --url and --install. Use haos for Home Assistant OS or docker for
Home Assistant Container. A docker context needs --container unless it already has one.
Updating keeps values you do not supply, except switching to haos drops the container
name. This command does not select the context or verify its connection.
Context names start with a lowercase letter or digit and can also contain dashes.
--url must be an HTTP or HTTPS base URL, optionally with a path, but without credentials,
a query, or a fragment.
Use --no-ssh to remove an existing SSH target; it cannot be combined with --ssh.
Use --component to set the allowlist of custom component domains that
\`hactl components\` may touch; repeat it for each domain and it replaces the whole
list. Domains match ^[a-z0-9_]+$. Use --no-components to remove the allowlist; it
cannot be combined with --component.
Prints the saved context as JSON with its token status and, if active, what selected
it (see \`hactl ctx list --help\`). If the token is missing, prints a hint on standard error.
Store the token with \`hactl ctx token-set <name>\` and select it with \`hactl ctx use <name>\`.
For a headless run, set HACTL_CONTEXT and HACTL_TOKEN instead.

Replace the example URL, SSH target and container name with your own.

  hactl ctx set home --url https://ha.example.com --install haos --ssh operator@ha.example.com
  hactl ctx set lab --url http://ha.example.com:8123 --install docker --container homeassistant`
  },
  parameters: {
    flags: {
      url: text('Home Assistant base URL', 'url'),
      install: { kind: 'enum', values: ['haos', 'docker'], optional: true, brief: 'Install type' },
      container: text('Container name for Docker; required if none is saved', 'name'),
      ssh: text('SSH target for verification, e.g. operator@ha.example.com', 'target'),
      noSsh: { kind: 'boolean', optional: true, brief: 'Remove the SSH target' },
      component: {
        kind: 'parsed',
        parse: String,
        variadic: true,
        optional: true,
        brief: 'Allowed custom component domain (repeatable); replaces the list',
        placeholder: 'domain'
      },
      noComponents: {
        kind: 'boolean',
        optional: true,
        brief: 'Remove the custom component allowlist'
      }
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
    if (flags.noComponents === true && (flags.component ?? []).length > 0) {
      throw new UsageError('--component and --no-components cannot be combined');
    }

    const ssh = flags.noSsh === true ? undefined : (flags.ssh ?? existing?.ssh);
    const components =
      flags.noComponents === true
        ? undefined
        : (flags.component ?? []).length > 0
          ? flags.component
          : existing?.components;
    const definition = contextDefinition({
      name,
      url: flags.url ?? existing?.url,
      install: buildInstall(flags, existing),
      ...(ssh === undefined ? {} : { ssh }),
      ...(components === undefined ? {} : { components })
    });
    if (definition instanceof type.errors) {
      throw new UsageError(`invalid context "${name}": ${redactText(definition.summary)}`);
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
