import { kinds, byApplyOrder } from '../kinds/index.ts';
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

/** The `hactl apply --help` kinds table; consecutive kinds with equal help share a row. */
export function applyKindsTable(): string {
  const rows: { names: string; help: string }[] = [];
  for (const kind of byApplyOrder) {
    const last = rows[rows.length - 1];
    if (last !== undefined && last.help === kind.write.help) {
      last.names += `, ${kind.name}`;
    } else {
      rows.push({ names: kind.name, help: kind.write.help });
    }
  }
  return rows
    .map(({ names, help }) =>
      help
        .split('\n')
        .map((text, index) =>
          // Shared rows keep at least three spaces before the description column.
          index === 0
            ? `  ${names.padEnd(Math.max(26, names.length + 3))}${text}`
            : `${' '.repeat(28)}${text}`
        )
        .join('\n')
    )
    .join('\n');
}
