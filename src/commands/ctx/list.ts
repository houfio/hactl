import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../cli/context.ts';
import { printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { listContexts } from '../../operations/profiles.ts';

export const listCommand = buildCommand<{}, [], HactlContext>({
  docs: {
    brief: 'List contexts and show which one is active',
    fullDescription: page({
      examples: [`hactl ctx list`],
      details: `Prints a JSON array in saved order, or [] if no contexts exist. Each entry has "name",
"url", "install" and "token" ("set", "missing", "unknown" or "env"), plus "ssh" if set.
The active entry adds "active" with "source" (env, project or global) and "path" if a
file selected it. A selection naming an undefined context fails with context_not_found.
\`hactl ctx --help\` explains how the active context is chosen.`
    })
  },
  parameters: {},
  async func() {
    printJson(this, await listContexts(this));
  }
});
