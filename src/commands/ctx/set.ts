import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import {
  contextDefinition,
  findContext,
  loadContexts,
  parseContextName,
  resolveContext,
  saveContexts
} from '../../contexts.ts';
import { UsageError } from '../../errors.ts';
import { configFolder } from '../../paths.ts';

interface SetFlags {
  readonly url?: string;
  readonly install?: 'haos' | 'docker';
  readonly ssh?: string;
  readonly configDir?: string;
  readonly container?: string;
}

const text = (brief: string, placeholder: string) =>
  ({ kind: 'parsed', parse: String, optional: true, brief, placeholder }) as const;

export const setCommand = buildCommand<SetFlags, [string], HactlContext>({
  docs: {
    brief: 'Create a context, or update the given fields of an existing one (does not switch to it)'
  },
  parameters: {
    flags: {
      url: text('Home Assistant base URL', 'url'),
      install: { kind: 'enum', values: ['haos', 'docker'], optional: true, brief: 'Install type' },
      ssh: text(
        'SSH target, user@host (required for docker; haos defaults to root@<url host>)',
        'target'
      ),
      configDir: text('Path of /config on the SSH host', 'path'),
      container: text('Container name (docker only; default homeassistant)', 'name')
    },
    positional: {
      kind: 'tuple',
      parameters: [{ brief: 'Context name', placeholder: 'name', parse: parseContextName }]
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
        throw new UsageError(
          `creating context "${name}" requires ${missing.join(' and ')}`,
          `Run \`hactl ctx set ${name} --url <url> --install <haos|docker>\`.`
        );
      }
    }

    const merged: Record<string, string> = { ...existing, name };
    for (const [key, value] of Object.entries(flags)) {
      if (typeof value === 'string') {
        merged[key] = value;
      }
    }

    if (merged['install'] === 'docker' && merged['ssh'] === undefined) {
      throw new UsageError(
        `docker contexts require --ssh`,
        `Add \`--ssh <user@host>\` for the Docker host.`
      );
    }
    if (merged['install'] === 'haos' && merged['container'] !== undefined) {
      throw new UsageError(
        `--container only applies to docker contexts`,
        `Remove --container, or use --install docker.`
      );
    }

    const definition = contextDefinition(merged);
    if (definition instanceof type.errors) {
      throw new UsageError(
        `invalid context "${name}": ${definition.summary}`,
        'Fix the flags named above and try again.'
      );
    }

    const updated =
      existing === undefined
        ? [...contexts, definition]
        : contexts.map((c) => (c.name === name ? definition : c));
    await saveContexts(folder, updated);

    const token = await this.keychain.get(name).then(
      (secret) => (secret === undefined ? 'missing' : 'set'),
      () => 'missing'
    );
    printJson(this, { ...resolveContext(definition), token });
    if (token === 'missing') {
      this.process.stderr.write(
        `next: ask the user to run \`hactl ctx token-set ${name}\` to store its token\n`
      );
    }
  }
});
