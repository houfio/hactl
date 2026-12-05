import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { deleteCommand } from './delete.ts';
import { listCommand } from './list.ts';
import { setCommand } from './set.ts';
import { tokenSetCommand } from './token-set.ts';
import { useCommand } from './use.ts';
import { verifyCommand } from './verify.ts';

export const ctxRoutes = buildRouteMap<
  'list' | 'use' | 'set' | 'delete' | 'token-set' | 'verify',
  HactlContext
>({
  routes: {
    list: listCommand,
    use: useCommand,
    set: setCommand,
    delete: deleteCommand,
    'token-set': tokenSetCommand,
    verify: verifyCommand
  },
  docs: {
    brief: 'Manage contexts: the Home Assistant instances hactl can talk to',
    fullDescription: `Manage contexts: the Home Assistant instances hactl can talk to

A context is a named connection profile for a Home Assistant instance: its URL, install type
(haos or docker), and optionally an SSH target. Commands that talk to Home Assistant use the
active context. Use \`hactl ctx verify\` to check its connection.

Install types:
  haos    Home Assistant OS. Over SSH, the add-on must expose the config at /config.
  docker  A container, named with --container. Over SSH, hactl reads /config inside it.

SSH is optional. If configured, \`hactl ctx verify\` checks it using noninteractive login
and a known host key.

Which context is active, from the first that sets it:
  1. a non-empty HACTL_CONTEXT in the environment
  2. the nearest .hactl.json, searching upward from the current folder
  3. the global config.json

HACTL_CONTEXT selects an existing context for this process. If it is set and non-empty,
selection files are not read. Otherwise, an empty project settings object ({}) falls
back to the global selection, not to another ancestor's .hactl.json.
A .hactl.json can contain this entry; any other key is a config_error:
  {"context": "home"}

It can only select a name, not define the context or change where its token is sent.
Use \`hactl ctx list\` to see what selected the active context.

Files, in $XDG_CONFIG_HOME/hactl or else ~/.config/hactl:
  contexts.json  the context definitions
  config.json    the globally selected context

Tokens are stored in the OS keychain, not in these files. Linux requires both secret-tool
(libsecret-tools on Debian and Ubuntu) and a working Secret Service. macOS uses Keychain.
Give the token to \`hactl ctx token-set\` by prompt or standard input, not as an argument.

A non-empty HACTL_TOKEN replaces the keychain token only for the context named by
HACTL_CONTEXT. Without HACTL_CONTEXT, commands that need a token fail with usage_error.
Empty values for either variable count as unset. Keep HACTL_TOKEN in your CI secret store:
anything that can read the process environment can read it. hactl removes HACTL_TOKEN
from the environment of subprocesses it starts.

A context is printed as:
  {"name", "url", "install": {"type", "container"}, "ssh", "token", "active": {"source", "path"}}
"token" is "set", "missing", "unknown" (keychain unavailable or failed) or "env"
(HACTL_TOKEN applies). "active" is only on the active context: "source" is env, project or global,
and "path" is the file that selects it, omitted for env.`
  }
});
