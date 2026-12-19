import type { Command } from '@commander-js/extra-typings';
import type { HactlContext } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { addContextDeleteCommand } from './delete.ts';
import { addContextListCommand } from './list.ts';
import { addLoginCommands } from './login.ts';
import { addContextSetCommand } from './set.ts';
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

First connection (Home Assistant OS or Container)
  hactl context set home --url https://ha.example.com --mode read-only
  hactl context login home
  hactl overview
For a manual token use hactl context login home --token. Login and logout can
create or revoke HA sessions even in read-only mode. Deletion is local only.
The first profile becomes the global choice on a fresh setup. Switch later
with hactl context use <name>. Test the active profile with hactl context verify.

Access mode
  read-only permits inspection, local changes (including sync pull and forget)
  and supported --dry-run previews. It blocks live calls, even data-only services,
  and all flow commands except flow available. Neither --force nor HACTL_TOKEN
  overrides the mode. This protects against mistakes through this profile, not
  direct credential use, other profiles or changes to the profile itself.
  To allow writes, run hactl context set home --mode read-write. HA permissions
  still apply. Use --mode read-only to restore the guard.

Optional SSH for packages and custom components
  hactl context set home --ssh user@host --install haos
  hactl context set home --ssh user@host --install docker --container ha
Use a known host key, noninteractive login and /config access in the app or
container. API-only profiles need neither SSH nor installation details.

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
  Concurrent profile and selection changes wait up to 12 seconds per lock.
  On conflict, retry. Remove a lock only after confirming its owner stopped.
  Check context list before retrying an interrupted change.

Headless use
  HACTL_TOKEN overrides the keychain for HACTL_CONTEXT only. Empty values are
  unset. A token without a context fails with usage_error when authentication
  is required. Protect the environment; hactl strips the token from child tools.

JSON entries include name, url, mode, auth and optional ssh and active fields.
See hactl context list --help for details. For older contexts.json files,
manually add "mode":"read-only" or "mode":"read-write" to every profile before
running context set. There is no default. If upgrading from top-level install,
remove top-level install from each profile. If ssh was a string, replace it with
{"target":"user@host","install":"haos"} or
{"target":"user@host","install":"docker","container":"ha"} using your values.`
      })
    );
  addContextListCommand(group, ctx);
  addContextUseCommand(group, ctx);
  addContextSetCommand(group, ctx);
  addContextDeleteCommand(group, ctx);
  addLoginCommands(group, ctx);
  addContextVerifyCommand(group, ctx);
}
