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
    fullDescription: `A context is a saved connection. Check selection with hactl ctx list.

Set up Home Assistant OS
  hactl ctx set home --url https://ha.example.com --install haos
  hactl ctx token-set home
  hactl ctx use home
  hactl ctx verify
For Container use --install docker --container <name>. Optional SSH needs a
known host key, noninteractive login and /config access in the app or container.

Selection (first match wins)
  1. Non-empty HACTL_CONTEXT
  2. Nearest .hactl.json, starting in the current directory
  3. Global config.json
A project can only select a name: {"context": "home"}. Other keys fail with
config_error. An empty object uses the global choice, not a parent project.

Storage
  $XDG_CONFIG_HOME/hactl or ~/.config/hactl holds contexts.json (profiles)
  and config.json (global choice). Tokens use macOS Keychain or Linux Secret
  Service with secret-tool (libsecret-tools on Debian and Ubuntu).

Headless use
  HACTL_TOKEN overrides the keychain for HACTL_CONTEXT only. Empty values are
  unset. A token without a context fails with usage_error when authentication
  is required. Protect the environment; hactl strips the token from child tools.

JSON profiles include name, url, install (type and Docker container), optional
ssh and token status. See hactl ctx list --help for active selection fields.`
  }
});
