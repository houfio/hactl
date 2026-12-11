import { buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../../cli/context.ts';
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
    brief: 'Manage Home Assistant connection profiles',
    fullDescription: `Manage Home Assistant connection profiles

A context is a named connection profile for a Home Assistant instance: its URL, install
type and optionally an SSH target. The active context is the profile selected for the
command. \`hactl ctx verify\` checks it.

Install types:
  haos    Home Assistant OS. Over SSH, the app (add-on) must expose /config.
  docker  Home Assistant Container, named with --container. SSH checks /config inside it.

SSH is optional. When set, \`hactl ctx verify\` checks a noninteractive login with a
known host key.

Which context is active, first match wins:
  1. a non-empty HACTL_CONTEXT in the environment
  2. the nearest .hactl.json, searching upward from the current folder
  3. the global config.json

An empty project settings object ({}) falls back to the global selection, not another
ancestor's .hactl.json. A .hactl.json can only select a name, never define a context
or change where its token is sent. Any other key is a config_error:
  {"context": "home"}

Files, in $XDG_CONFIG_HOME/hactl or else ~/.config/hactl:
  contexts.json  the context definitions
  config.json    the globally selected context

Tokens live in the OS keychain, not these files. Linux needs secret-tool
(libsecret-tools on Debian and Ubuntu) and a working Secret Service. macOS uses
Keychain. Give the token to \`hactl ctx token-set\` by prompt or standard input, never
as an argument.

A non-empty HACTL_TOKEN replaces the keychain token only for the context HACTL_CONTEXT
names. Without HACTL_CONTEXT, commands that need a token fail with usage_error. Empty
values count as unset. Keep HACTL_TOKEN in your CI secret store: anything that can
read the process environment can read it. hactl removes HACTL_TOKEN from the
environment of subprocesses it starts.

Each context object has "name", "url", "install" and "token". "install" has "type"
and, for "docker", "container". "ssh" is omitted without an SSH target. "token" is
"set", "missing", "unknown" (keychain unavailable or failed) or "env" (HACTL_TOKEN
applies). "active" appears only on the active context: "source" is env, project or
global and "path" is the file that selected it, omitted for env.`
  }
});
