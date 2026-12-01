export type ErrorCode =
  | 'config_error'
  | 'context_not_found'
  | 'no_context'
  | 'token_missing'
  | 'keychain_unavailable'
  | 'usage_error';

/** An expected failure: a stable code for machines, a message, and the next step to take. */
export abstract class HactlError extends Error {
  abstract readonly code: ErrorCode;
  readonly hint: string;

  constructor(message: string, hint: string) {
    super(message);
    this.hint = hint;
  }

  format(): string {
    return `${this.code}: ${this.message}\nhint: ${this.hint}`;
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

/** Hint listing the defined context names, shared by several errors. */
export function definedNamesHint(names: readonly string[]): string {
  return names.length === 0
    ? 'No contexts are defined; create one with `hactl ctx set <name> --url <url> --install <haos|docker>`.'
    : `Defined contexts: ${names.join(', ')}.`;
}
