import { type } from 'arktype';
import { HaCommandError, HaError, TimeoutError } from '../core/errors.ts';
import type { Schema } from '../local/json-file.ts';
import { parseResult } from './http.ts';
import { nullableText } from './schemas.ts';
import type { HaSession } from './websocket.ts';

const metadata = type({
  statistic_id: 'string',
  source: 'string',
  'name?': nullableText,
  mean_type: '0 | 1 | 2',
  has_sum: 'boolean',
  'display_unit_of_measurement?': nullableText,
  'statistics_unit_of_measurement?': nullableText,
  'unit_class?': nullableText
}).array();

export async function readStatistics<T>(
  session: HaSession,
  command: 'recorder/get_statistics_metadata' | 'recorder/statistics_during_period',
  parameters: Record<string, unknown>,
  schema: Schema<T>
) {
  try {
    return parseResult(schema, await session.send(command, parameters), command);
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'unknown_command')
      throw new HaError(error.message, 'Check that Recorder is enabled and supports statistics.');
    if (error instanceof TimeoutError)
      throw new TimeoutError(
        error.message,
        'Try fewer statistic IDs or a narrower history window.'
      );
    throw error;
  }
}

export function statisticMetadata(session: HaSession, ids?: readonly string[]) {
  return readStatistics(
    session,
    'recorder/get_statistics_metadata',
    ids ? { statistic_ids: ids } : {},
    metadata
  );
}
