import { KeychainUnavailableError } from '../errors.ts';
import type { ToolResult } from '../run.ts';

export function toolFailed(
  tool: string,
  action: string,
  result: ToolResult
): KeychainUnavailableError {
  const detail = result.stderr.trim();
  return new KeychainUnavailableError(
    `\`${tool}\` failed to ${action} (exit ${result.code}${detail === '' ? '' : `: ${detail}`})`,
    'Check that the keychain is unlocked and that hactl may use it, then try again.'
  );
}
