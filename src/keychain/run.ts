import { KeychainUnavailableError } from '../errors.ts';
import { redactText } from '../redact.ts';
import type { ToolResult } from '../run.ts';
import type { Secret } from '../secret.ts';

export function toolFailed(
  tool: string,
  action: string,
  result: ToolResult,
  token?: Secret
): KeychainUnavailableError {
  const detail = redactText(result.stderr.trim(), token);
  return new KeychainUnavailableError(
    `\`${tool}\` failed to ${action} (exit ${result.code}${detail === '' ? '' : `: ${detail}`})`,
    'Unlock the keychain and allow hactl to use it, or set HACTL_CONTEXT and HACTL_TOKEN.'
  );
}
