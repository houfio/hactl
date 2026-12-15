import { kinds } from '../kinds/index.ts';
import type { Writable } from '../kinds/kind.ts';
import { page } from './page.ts';
const yesNo = (value: boolean) => (value ? 'yes' : 'no');

/** The capability table printed by `hactl get --help` and `hactl apply --help`. */
export function capabilityTable(): string {
  const rows = kinds.map((kind) => [
    kind.name,
    'yes',
    yesNo(kind.write?.canCreate === true),
    yesNo(kind.write !== undefined && kind.write.input.type !== 'none'),
    yesNo(kind.write?.canDelete === true),
    [kind.brief, kind.write?.usesSsh === true ? 'needs SSH' : '', kind.write?.note ?? '']
      .filter(Boolean)
      .join('; ')
  ]);
  const header = ['Kind', 'Get', 'Create', 'Update', 'Delete', 'Notes'];
  const widths = header.map((_, column) =>
    Math.max(header[column]!.length, ...rows.map((row) => row[column]!.length))
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column]!))
      .join('  ')
      .trimEnd();
  return [line(header), ...rows.map(line)].join('\n');
}

export function applyHelp({ name, plural, write }: Writable) {
  const { input, canCreate, canDelete, exampleId } = write;
  const flags = ['dryRun', 'ifHash'];
  const actions = [];
  if (canCreate) actions.push('create');
  if (input.type !== 'none') {
    actions.push('update');
    flags.push(input.type, 'allowUnknownRefs');
  }
  if (canDelete) {
    flags.push('delete');
    actions.push('delete');
  }
  const argument =
    input.type === 'file'
      ? '--file item.yaml'
      : input.type === 'dir'
        ? `--dir ./${exampleId}`
        : '--delete';
  const example = `hactl apply ${name} ${exampleId} ${argument} --dry-run`;
  const sample =
    input.type === 'file'
      ? `\n\nitem.yaml\n${input.example
          .split('\n')
          .map((line) => `  ${line}`)
          .join('\n')}`
      : '';
  const details = `ID: hactl get ${plural}. ${write.help}${sample}

Preview: operation, kind, id, live hash (if present), diff, issues and any validation errors. Nothing is written.

Write: operation, kind, id, verified and the resulting hash unless deleted. A stale --if-hash blocks changes with conflict. See hactl apply --help for shared checks and failures.`;
  return {
    flags,
    text: `Apply ${name}: ${actions.join(', ')}

Usage: hactl apply ${name} <id> ${[input.type === 'file' ? '--file <path|->' : input.type === 'dir' ? '--dir <path>' : '', canDelete ? '--delete' : ''].filter(Boolean).join(' | ')} [options]

${page({ examples: [example], notice: write.usesSsh ? 'Requires SSH. A mirror removes omitted files.' : 'Use an admin token. Without --dry-run this changes Home Assistant.', details })}`
  };
}
