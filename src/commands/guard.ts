import type { Reference } from '../config-store.ts';
import { ConflictError, NotFoundError, UsageError } from '../errors.ts';
import { compact } from '../resources.ts';

/** Parses an --if-hash value: the 64-digit hex SHA-256 a dry run or get printed, lowercased. */
export function parseHash(input: string): string {
  if (!/^[a-f0-9]{64}$/i.test(input)) {
    throw new UsageError('--if-hash must be a 64-digit hexadecimal SHA-256 hash');
  }
  return input.toLowerCase();
}

export function requireDryRunOrHash(flags: { dryRun?: boolean; ifHash?: string }): void {
  if ((flags.dryRun === true) === (flags.ifHash !== undefined)) {
    throw new UsageError('exactly one of --dry-run or --if-hash <sha256> is required');
  }
}

interface GuardText {
  readonly name: string;
  readonly absent: string;
  readonly present: string;
  readonly hint: string;
  readonly absentHint?: string;
  readonly presentHint?: string;
}

/** Conflict when the live hash (null when the target is absent) fails the --if-hash/--if-absent guard. */
export function checkLiveGuard(
  live: string | null,
  flags: { ifHash?: string; ifAbsent?: boolean },
  text: GuardText
): void {
  if (flags.ifHash !== undefined) {
    if (live === null) {
      throw new ConflictError(
        `${text.name} ${text.absent}, so --if-hash cannot match`,
        text.absentHint ?? text.hint
      );
    }
    if (live !== flags.ifHash) {
      throw new ConflictError(`${text.name} changed since the --if-hash hash was read`, text.hint);
    }
  }
  if (flags.ifAbsent === true && live !== null) {
    throw new ConflictError(
      `${text.name} ${text.present}, so --if-absent cannot match`,
      text.presentHint ?? text.hint
    );
  }
}

export const issueList = (issues: readonly Reference[]) =>
  issues.map((issue) => compact({ path: issue.path, kind: issue.kind, reference: issue.id }));

export function requireKnownRefs(
  issues: readonly Reference[],
  flags: { dryRun?: boolean; allowUnknownRefs?: boolean }
): void {
  if (flags.dryRun !== true && issues.length > 0 && flags.allowUnknownRefs !== true) {
    const ref = issues[0]!;
    throw new NotFoundError(
      `${ref.kind} "${ref.id}" referenced at ${ref.path} does not exist`,
      'Pass --allow-unknown-refs to write the config anyway.'
    );
  }
}
