import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { UsageError } from '../../core/errors.ts';
import { parseContextName } from '../../local/contexts.ts';
import { login, logout } from '../../operations/login.ts';

export function addLoginCommands(parent: Command, ctx: HactlContext) {
  parent
    .command('login')
    .summary('Sign in through Home Assistant or supply a long-lived token')
    .configureHelp(
      page({
        notice:
          'Verifies HTTP and WebSocket access before replacing the named keychain credential.',
        examples: ['hactl context login home', 'hactl context login home --token'],
        details: `Create a profile with context set first. Browser login opens Home Assistant on this machine (open on macOS, xdg-open on Linux) and waits five minutes for a loopback callback. Use HTTPS outside trusted networks: HTTP sends credentials in cleartext. Only sign in to a trusted URL.

Without a local browser or compatible OAuth server, create a long-lived token in your HA profile under Security. --token takes no value. Paste at the hidden prompt or pipe to standard input (one trailing newline is removed). Never pass a secret in an argument.

Requires macOS Keychain or Linux Secret Service and secret-tool. No SSH or admin access required. Failed verification keeps the old login. Successful replacement attempts to revoke the previous browser grant. Browser sessions refresh automatically during use, also within a long command; sign in again if expired or revoked.

Returns the updated JSON entry without changing selection. HACTL_CONTEXT with HACTL_TOKEN still overrides the stored credential. Unset HACTL_TOKEN to test the saved login.`
      })
    )
    .argument('<name>', 'Existing context', (value) => {
      try {
        return parseContextName(value);
      } catch {
        // A pasted token can be mistaken for the name. Never echo it.
        throw new UsageError(
          'expected a valid context name',
          'Check hactl context list. Supply a manual token through standard input, not an argument.'
        );
      }
    })
    .option('--token', 'Read a long-lived token instead of opening the browser')
    .action(async (name, flags) => printJson(ctx, await login(ctx, name, flags.token === true)));
  parent
    .command('logout')
    .summary('Revoke a browser login or forget a manual token')
    .configureHelp(
      page({
        examples: ['hactl context logout home'],
        details: `Revokes the named browser session in HA before clearing the OS keychain. If revocation fails, the credential is kept for retry. Restore the original URL if it changed. To remove a profile offline, revoke its session in HA yourself and use context delete.

Manual tokens are removed locally only. HACTL_TOKEN, profile and selection are unchanged. Returns the resulting context entry as JSON, even if already signed out.`
      })
    )
    .argument('<name>', 'Existing context', parseContextName)
    .action(async (name) => printJson(ctx, await logout(ctx, name)));
}
