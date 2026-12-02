export type ErrorCode =
  | 'config_error'
  | 'context_not_found'
  | 'no_context'
  | 'token_missing'
  | 'keychain_unavailable'
  | 'usage_error'
  | 'unreachable'
  | 'unauthorized'
  | 'ha_error'
  | 'ssh_not_configured'
  | 'ssh_failed'
  | 'install_mismatch'
  | 'container_not_running'
  | 'config_dir_missing'
  | 'not_found'
  | 'not_a_binary'
  | 'upgrade_not_writable'
  | 'download_failed';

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

export class UnauthorizedError extends HactlError {
  readonly code = 'unauthorized';
}

export class HaError extends HactlError {
  readonly code = 'ha_error';
}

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

export function definedNamesHint(names: readonly string[]): string {
  return names.length === 0
    ? 'Create one with `hactl ctx set`.'
    : `Defined contexts: ${names.join(', ')}.`;
}
