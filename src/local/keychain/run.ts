import { KeychainUnavailableError } from '../../core/errors.ts';
import type { ToolResult } from '../../ha/run.ts';

export function toolFailed(
  tool: string,
  action: 'read' | 'store' | 'delete',
  result: ToolResult
): KeychainUnavailableError {
  // A keychain CLI can echo its input on failure.
  return new KeychainUnavailableError(
    `\`${tool}\` failed to ${action} the credential (exit ${result.code})`,
    'Unlock the keychain and allow hactl to use it, or set HACTL_CONTEXT and HACTL_TOKEN.'
  );
}
