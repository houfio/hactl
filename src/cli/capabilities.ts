import { kinds, syncKind, type SyncKind } from '../kinds/index.ts';
import type { Applicable, Writable } from '../kinds/kind.ts';
import { itemPath } from '../sync/workspace.ts';
import { page } from './page.ts';
const yesNo = (value: boolean) => (value ? 'yes' : 'no');

/** Create and update use apply; removal uses delete. */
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

export function pullHelp(name: SyncKind) {
  const { plural, sync, write, withReader, singleton } = syncKind(name);
  const id = write.exampleId;
  const command = `hactl sync pull ${name}${singleton ? '' : ` ${id}`}`;
  const details = [
    singleton
      ? `No ID. Inspect with hactl get ${plural}. Unconfigured: not_found.`
      : `ID: ${withReader((get) => get.idBrief)}. List with hactl get ${plural}. An unavailable item fails with not_found.`,
    `Path: ${itemPath(name, id)} in the current directory. ${sync.representation}`,
    'Returns JSON { kind, id, path } and records the exported hash in hactl-lock.json. Review files for credentials before sharing them.',
    'Local edits cause conflict. Move the edited item outside the workspace and retry. Use --force only to discard those edits.',
    sync.tracking &&
      'Requires a registry entry. Pull follows renames by registry ID. Resolve an occupied destination first, even with --force. Rename in HA, not via entityId in the file.',
    sync.keep
      ? write.canCreate
        ? `A missing locked file blocks push. Use hactl sync forget ${name} to stop tracking without changing HA.`
        : 'Sync never creates or deletes these records. A missing locked file blocks push.'
      : 'Removing a locked item from the workspace can delete it in HA on push.',
    'Review with git diff and hactl sync push --dry-run before pushing.'
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    brief: `Export one ${name} to the workspace`,
    fullDescription: page({
      examples: [`${command} --dry-run`, command],
      notice: `Local changes only. ${write.usesSsh ? 'Requires SSH.' : 'Use an admin token for stored configuration.'}`,
      details: `Preview returns an array of local actions. See hactl sync pull --help.\n\n${details}`
    })
  };
}

export function deleteHelp({ name, plural, write, withReader }: Writable) {
  return page({
    notice: `${write.usesSsh ? 'Requires SSH.' : 'Use an admin token.'} Without --dry-run this removes the item without confirmation.`,
    examples: [`hactl delete ${name} ${write.exampleId} --dry-run`],
    details: `${withReader((get) => get.idBrief)} from hactl get ${plural}. ${write.deleteHelp ?? ''}

Preview returns operation, kind, id, live hash, diff and issues. Pass the hash to --if-hash to block a changed target with conflict. An unguarded missing item fails with not_found. Success returns operation, kind, id and verified: true after checking absence. No backup is kept.`
  });
}

export function applyHelp({ name, plural, write, singleton }: Applicable) {
  const { input, canCreate, exampleId } = write;
  const argument = input.type === 'dir' ? `--dir ./${exampleId}` : '--file item.yaml';
  const suffix = singleton ? '' : ` ${exampleId}`;
  const example = `hactl apply ${name}${suffix} ${argument} --dry-run`;
  const sample =
    input.type === 'file'
      ? `\n\nFor an existing item, start with hactl get ${plural}${suffix} --config > item.yaml. Edit the complete document and preview: omitted settings reset. To guard the write, replace --dry-run with --if-hash followed by the preview hash.\n\nitem.yaml\n${input.example
          .split('\n')
          .map((line) => `  ${line}`)
          .join('\n')}`
      : '';
  const details = `${singleton ? 'No ID. Inspect with' : 'ID:'} hactl get ${plural}. ${write.help}${sample}

Preview: operation, kind, id, live hash (if present), diff, issues and any validation errors. Nothing is written.

Write: operation, kind, id, verified and the resulting hash. A stale --if-hash blocks changes with conflict. See hactl apply --help for shared checks and failures.${write.canDelete ? ` For removal see hactl delete ${name} --help.` : ''}`;
  return {
    brief: `Apply ${name}: ${canCreate ? 'create, ' : ''}update`,
    fullDescription: page({
      examples: [example],
      notice:
        input.type === 'source'
          ? 'Requires SSH. Replaces the entire source file.'
          : write.usesSsh
            ? 'Requires SSH. A mirror removes omitted files.'
            : 'Use an admin token. Without --dry-run this changes Home Assistant.',
      details
    })
  };
}
