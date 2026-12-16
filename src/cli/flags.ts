import type { CommandUnknownOpts } from '@commander-js/extra-typings';
import { UsageError } from '../core/errors.ts';

export function checkKindHelp(group: CommandUnknownOpts, path: string) {
  group.on('beforeHelp', () => {
    const kind = group.args[0];
    if (kind && !kind.startsWith('-'))
      throw new UsageError(`Unsupported kind "${kind}"`, `See hactl ${path} --help.`);
  });
}

export const positiveInteger = (flag: string) => (input: string) => {
  const value = Number(input);
  if (!/^\d+$/.test(input) || !Number.isSafeInteger(value) || value < 1) {
    throw new UsageError(`${flag} must be a whole number, 1 or more`);
  }
  return value;
};

export const collect = (value: string, previous: string[] = []) => [...previous, value];
