import type { Command } from '@commander-js/extra-typings';
import { page } from '../../cli/page.ts';
export function registerContext(parent: Command) {
  return parent
    .command('ctx')
    .summary('Manage Home Assistant connection profiles')
    .configureHelp(
      page({
        examples: ['hactl ctx list', 'hactl ctx verify'],
        details: `A context is a saved connection. Check selection with hactl ctx list.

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
ssh and token status. See hactl ctx list --help for active selection fields.`
      })
    );
}
