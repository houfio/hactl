import { KeychainUnavailableError } from '../../core/errors.ts';
import type { ToolResult } from '../../ha/run.ts';

export function toolFailed(
  tool: string,
  action: string,
  result: ToolResult
): KeychainUnavailableError {
  // A keychain CLI can echo its input on failure.
  const detail =
    action === 'store the token' && result.stderr !== 'could not write to the tool stdin'
      ? ''
      : result.stderr.trim();
  return new KeychainUnavailableError(
    `\`${tool}\` failed to ${action} (exit ${result.code}${detail === '' ? '' : `: ${detail}`})`,
    'Unlock the keychain and allow hactl to use it, or set HACTL_CONTEXT and HACTL_TOKEN.'
  );
}
