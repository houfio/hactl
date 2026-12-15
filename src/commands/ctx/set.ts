import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../cli/context.ts';
import { printJson } from '../../cli/context.ts';
import { contextNameParameter } from '../../cli/flags.ts';
import { page } from '../../cli/page.ts';
import { setContext, type SetFlags } from '../../operations/profiles.ts';

const text = (brief: string, placeholder: string) =>
  ({ kind: 'parsed', parse: String, optional: true, brief, placeholder }) as const;

export const setCommand = buildCommand<SetFlags, [string], HactlContext>({
  docs: {
    brief: 'Create or update a context',
    fullDescription: page({
      notice: `Saves a local profile without selecting it or testing the connection.`,
      examples: [
        `hactl ctx set home --url https://ha.example.com --install haos`,
        `hactl ctx set lab --url http://ha.example.com --install docker --container ha`
      ],
      details: `Creating requires --url and --install: haos for Home Assistant OS, docker for Home
Assistant Container. A docker context needs --container unless one is saved. Updating
keeps values you do not supply, except switching to haos drops the container name.


Context names start with a lowercase letter or digit and can also contain dashes.
--url must be an HTTP or HTTPS base URL, optionally with a path, but without
credentials, a query or a fragment. --no-ssh removes the SSH target and cannot be
combined with --ssh.

Returns the saved profile as JSON (see hactl ctx list --help). A missing token adds a hint on stderr. For the first example, run hactl ctx token-set home, hactl ctx use home, then hactl ctx verify. For headless use see hactl ctx --help.`
    })
  },
  parameters: {
    flags: {
      url: text('Home Assistant base URL', 'url'),
      install: { kind: 'enum', values: ['haos', 'docker'], optional: true, brief: 'Install type' },
      container: text('Container name for docker, required if none is saved', 'name'),
      ssh: text(
        'SSH target for components and verification, e.g. operator@ha.example.com',
        'target'
      ),
      noSsh: { kind: 'boolean', optional: true, brief: 'Remove the SSH target' }
    },
    positional: {
      kind: 'tuple',
      parameters: [contextNameParameter]
    }
  },
  async func(flags, name) {
    const entry = await setContext(this, flags, name);
    printJson(this, entry);
    if (entry.token === 'missing') {
      this.process.stderr.write(`hint: Store a token with \`hactl ctx token-set ${name}\`.\n`);
    }
  }
});
