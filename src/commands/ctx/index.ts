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

A context is one Home Assistant instance: its name, URL, install type (haos or docker), and
optionally the SSH target of its host. Every command that talks to Home Assistant uses the
active context.

Install types:
  haos    Home Assistant OS. Over SSH, the add-on must expose the config at /config.
  docker  A container, named with --container. Over SSH, hactl reads /config inside it.

Without an SSH target, commands that need SSH fail with ssh_not_configured.

Which context is active, from the first file that sets it:
  1. the nearest .hactl.json, searching upward from the current folder
  2. the global config.json

A .hactl.json looks like this; any other key is a config_error:
  {"context": "home"}

It can only select a context, never define one, so a cloned repository cannot redirect
your token.

Files, in $XDG_CONFIG_HOME/hactl or else ~/.config/hactl:
  contexts.json  the context definitions
  config.json    the globally selected context

Tokens live only in the OS keychain (macOS Keychain, or the Linux Secret Service through
secret-tool). They are never written to a file, printed, or passed as an argument.

A context is printed as:
  {"name", "url", "install": {"type", "container"}, "ssh", "token", "active": {"source", "path"}}
"token" is set, missing or unknown (no keychain). "active" is only on the active context:
"source" is project or global, and "path" is the file that selects it.`
  }
});
