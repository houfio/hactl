import type { HactlContext } from '../context.ts';
import { collectSecrets, redactKnownError } from '../redact.ts';
import { states } from '../resources.ts';
import type { Secret } from '../secret.ts';
import type { HaSession } from '../ws.ts';
import { parseResult, withHa } from './get/read.ts';
import { readOnce, type Read } from './service.ts';

interface RecordedSession {
  readonly session: HaSession;
  readonly token: Secret;
  readonly read: Read;
  readonly current: typeof states.infer;
  readonly secrets: ReadonlySet<string>;
}

export async function withRecordedSession(
  context: HactlContext,
  use: (session: RecordedSession) => Promise<void>
): Promise<void> {
  await withHa(context, async (session, token) => {
    const read = readOnce(session);
    const current = parseResult(states, await read('get_states'), 'get_states', token);
    const secrets = collectSecrets(current);
    try {
      await use({ session, token, read, current, secrets });
    } catch (error) {
      throw redactKnownError(error, secrets, token);
    }
  });
}
