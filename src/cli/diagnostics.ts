import type { ErrorCode, HactlError } from '../core/errors.ts';
export const errorMeanings: Readonly<Record<ErrorCode | 'internal_error', string>> = {
  usage_error: 'Wrong command, flag or argument',
  config_error:
    'A context, settings or sync file is invalid or unreadable. The message names its path',
  context_not_found: 'The selected or named context is not defined',
  no_context: 'No context is selected',
  read_only:
    'The active context blocks changes to Home Assistant. Check hactl context list or preview with --dry-run where supported.',
  token_missing: 'No saved login or applicable HACTL_TOKEN. Use hactl context login <name>.',
  keychain_unavailable:
    'The OS keychain is unsupported, its tool is missing or an operation failed. ' +
    'HACTL_CONTEXT and HACTL_TOKEN bypass it for authentication only',
  unreachable: 'A connection or HTTP request failed, closed early or got no timely reply',
  timeout: 'An operation took too long or got no answer, including `hactl watch --until`',
  unauthorized:
    'Authentication failed. Repeat context login for an expired session, use login --token for a manual token, or replace a rejected HACTL_TOKEN.',
  config_invalid:
    'Home Assistant reported invalid configuration. Review validation errors before retrying.',
  ha_error:
    'A Home Assistant operation failed, was refused, returned an unexpected response or failed read-back verification',
  ssh_not_configured: 'The context has no SSH target (`context verify` skips SSH when none is set)',
  ssh_failed: 'The ssh executable is missing, or SSH failed to connect or authenticate',
  install_mismatch: "The context's install type does not match what Home Assistant reports",
  container_not_running: 'The Docker container is not running or could not be inspected',
  config_dir_missing: 'The config folder has no readable .HA_VERSION',
  not_found: 'A named thing, such as an entity, service or stored run, does not exist',
  not_a_binary: '`hactl upgrade` was run from npm or source, not from a release binary',
  upgrade_not_writable: '`hactl upgrade` cannot stage or replace the binary',
  download_failed:
    'A file could not be downloaded or did not pass its checks, such as a stream, a web page or a binary with a wrong digest',
  conflict:
    'A guard refused an operation, such as a stale --if-hash, an existing YAML definition, an unreloadable entry or a sync conflict. `sync push` checks conflicts before writing, but a conflict raised during the writes can still follow earlier operations',
  internal_error: 'An unexpected error occurred. The hint links to the issue tracker'
};

export function formatError({ code, message, hint }: HactlError): string {
  return `${code}: ${message}${hint === undefined ? '' : `\nhint: ${hint}`}`;
}
