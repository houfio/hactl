import type { HactlContext } from '../context.ts';
import { withHa, type HaReader } from '../ha.ts';
import { collectSecrets, redactKnownError } from '../redact.ts';
import type { states } from '../resources.ts';
import type { Secret } from '../secret.ts';
import type { HaSession } from '../ws.ts';

interface RecordedSession {
  readonly session: HaSession;
  readonly token: Secret;
  readonly read: HaReader;
  readonly current: typeof states.infer;
  readonly secrets: ReadonlySet<string>;
}

export async function withRecordedSession(
  context: HactlContext,
  use: (session: RecordedSession) => Promise<void>
): Promise<void> {
  await withHa(context, async ({ session, token, read }) => {
    const current = await read('states');
    const secrets = collectSecrets(current);
    try {
      await use({ session, token, read, current, secrets });
    } catch (error) {
      throw redactKnownError(error, secrets, token);
    }
  });
}
