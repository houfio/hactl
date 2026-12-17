import type { Command } from '@commander-js/extra-typings';
import type { HactlContext } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { addContextDeleteCommand } from './delete.ts';
import { addContextListCommand } from './list.ts';
import { addContextSetCommand } from './set.ts';
import { addContextTokenSetCommand } from './token-set.ts';
import { addContextUseCommand } from './use.ts';
import { addContextVerifyCommand } from './verify.ts';

export function addContextCommand(parent: Command, ctx: HactlContext) {
  const group = parent
    .command('context')
    .summary('Manage Home Assistant connection profiles')
    .configureHelp(
      page({
        examples: ['hactl context list', 'hactl context verify'],
        details: `A context is a saved connection. Check selection with hactl context list.

Set up Home Assistant OS
  hactl context set home --url https://ha.example.com --install haos
  hactl context token-set home
  hactl context use home
  hactl context verify
For Container use --install docker --container <name>. Optional SSH needs a
known host key, noninteractive login and /config access in the app or container.

Selection (first match wins)
  1. Non-empty HACTL_CONTEXT
  2. Nearest .hactl.json, starting in the current directory
  3. Global config.json
Project example: {"context":"home","workspace":"ha"}. Both keys are optional.
No context uses the global choice, not a parent project. Other keys fail with
config_error. Only projects can set workspace. HACTL_CONTEXT overrides the
name, not the sync directory. See hactl sync --help for path rules.

Storage
  $XDG_CONFIG_HOME/hactl or ~/.config/hactl holds contexts.json (profiles)
  and config.json (global choice). Tokens use macOS Keychain or Linux Secret
  Service with secret-tool (libsecret-tools on Debian and Ubuntu).

Headless use
  HACTL_TOKEN overrides the keychain for HACTL_CONTEXT only. Empty values are
  unset. A token without a context fails with usage_error when authentication
  is required. Protect the environment; hactl strips the token from child tools.

JSON profiles include name, url, install (type and Docker container), optional
ssh and token status. See hactl context list --help for active selection fields.`
      })
    );
  addContextListCommand(group, ctx);
  addContextUseCommand(group, ctx);
  addContextSetCommand(group, ctx);
  addContextDeleteCommand(group, ctx);
  addContextTokenSetCommand(group, ctx);
  addContextVerifyCommand(group, ctx);
}
