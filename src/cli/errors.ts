type ErrorCode =
  | 'config_error'
  | 'context_not_found'
  | 'no_context'
  | 'token_missing'
  | 'keychain_unavailable'
  | 'usage_error'
  | 'unreachable'
  | 'timeout'
  | 'unauthorized'
  | 'config_invalid'
  | 'ha_error'
  | 'ssh_not_configured'
  | 'ssh_failed'
  | 'install_mismatch'
  | 'container_not_running'
  | 'config_dir_missing'
  | 'not_found'
  | 'not_a_binary'
  | 'upgrade_not_writable'
  | 'download_failed'
  | 'conflict';

export const errorMeanings: Readonly<Record<ErrorCode | 'internal_error', string>> = {
  usage_error: 'Wrong command, flag or argument',
  config_error:
    'A context, settings or sync file is invalid or unreadable. The message names its path',
  context_not_found: 'The selected or named context is not defined',
  no_context: 'No context is selected',
  token_missing: 'The active context has no keychain token or applicable HACTL_TOKEN',
  keychain_unavailable:
    'The OS keychain is unsupported, its tool is missing or an operation failed. ' +
    'HACTL_CONTEXT and HACTL_TOKEN bypass it for authentication only',
  unreachable: 'A connection or HTTP request failed, closed early or got no timely reply',
  timeout: 'An operation took too long or got no answer, including `hactl watch --until`',
  unauthorized: 'Home Assistant rejected the token',
  config_invalid:
    'Home Assistant reported a configuration invalid: the YAML it would load, or an automation or script it would store',
  ha_error:
    'A Home Assistant operation failed, was refused, returned an unexpected response or failed read-back verification',
  ssh_not_configured: 'The context has no SSH target (`ctx verify` skips SSH when none is set)',
  ssh_failed: 'The ssh executable is missing, or SSH failed to connect or authenticate',
  install_mismatch: "The context's install type does not match what Home Assistant reports",
  container_not_running: 'The Docker container is not running or could not be inspected',
  config_dir_missing: 'The config folder has no readable .HA_VERSION',
  not_found: 'A named thing, such as an entity, service or stored run, does not exist',
  not_a_binary: '`hactl upgrade` was run from npm or source, not from a release binary',
  upgrade_not_writable: '`hactl upgrade` cannot stage or replace the binary',
  download_failed: 'The binary could not be downloaded or failed its digest or version check',
  conflict:
    'A guard refused an operation, such as a stale --if-hash, an existing YAML definition, an unreloadable entry or a sync conflict. `sync push` checks conflicts before writing, but a conflict raised during the writes can still follow earlier operations',
  internal_error: 'An unexpected error occurred. The hint links to the issue tracker'
};

/** An expected failure: a stable code for machines, a message, and a hint when the next step isn't obvious. */
export abstract class HactlError extends Error {
  abstract readonly code: ErrorCode;
  readonly hint: string | undefined;

  constructor(message: string, hint?: string) {
    super(message);
    this.hint = hint;
  }

  format(): string {
    return this.hint === undefined
      ? `${this.code}: ${this.message}`
      : `${this.code}: ${this.message}\nhint: ${this.hint}`;
  }
}

export class ConfigError extends HactlError {
  readonly code = 'config_error';
}

export class ContextNotFoundError extends HactlError {
  readonly code = 'context_not_found';
}

export class NoContextError extends HactlError {
  readonly code = 'no_context';
}

export class TokenMissingError extends HactlError {
  readonly code = 'token_missing';
}

export class KeychainUnavailableError extends HactlError {
  readonly code = 'keychain_unavailable';
}

export class UsageError extends HactlError {
  readonly code = 'usage_error';
}

export class UnreachableError extends HactlError {
  readonly code = 'unreachable';
}

export class TimeoutError extends HactlError {
  readonly code = 'timeout';
}

export class UnauthorizedError extends HactlError {
  readonly code = 'unauthorized';
}

export class ConfigInvalidError extends HactlError {
  readonly code = 'config_invalid';
}

export class HaError extends HactlError {
  readonly code = 'ha_error';
}

export class AdminRequiredError extends HaError {}

/** A WebSocket command HA answered with `success: false`. */
export class HaCommandError extends HaError {
  readonly haCode: string | undefined;
  readonly translationKey: string | undefined;

  constructor(message: string, haCode: string | undefined, translationKey: string | undefined) {
    super(message);
    this.haCode = haCode;
    this.translationKey = translationKey;
  }
}

export class SshNotConfiguredError extends HactlError {
  readonly code = 'ssh_not_configured';
}

export class SshFailedError extends HactlError {
  readonly code = 'ssh_failed';
}

export class InstallMismatchError extends HactlError {
  readonly code = 'install_mismatch';
}

export class ContainerNotRunningError extends HactlError {
  readonly code = 'container_not_running';
}

export class ConfigDirMissingError extends HactlError {
  readonly code = 'config_dir_missing';
}

export class NotFoundError extends HactlError {
  readonly code = 'not_found';
}

export class NotABinaryError extends HactlError {
  readonly code = 'not_a_binary';
}

export class UpgradeNotWritableError extends HactlError {
  readonly code = 'upgrade_not_writable';
}

export class DownloadFailedError extends HactlError {
  readonly code = 'download_failed';
}

export class ConflictError extends HactlError {
  readonly code = 'conflict';
}

export function definedNamesHint(names: readonly string[]): string {
  return names.length === 0
    ? 'Create one with `hactl ctx set`.'
    : `Defined contexts: ${names.join(', ')}.`;
}

/** The message of a network failure, never empty. */
export function causeMessage(error: unknown): string {
  // Trying several addresses (`localhost`) fails with an AggregateError that has no message.
  if (error instanceof AggregateError && error.message === '') {
    return causeMessage(error.errors[0]);
  }
  if (!(error instanceof Error)) {
    return String(error);
  }
  return error.message.trim() || error.name;
}
