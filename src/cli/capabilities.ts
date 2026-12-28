import type { CommandUnknownOpts } from '@commander-js/extra-typings';
import { wrapText } from '../core/util.ts';
import { kinds, syncKind, type SyncKind } from '../kinds/index.ts';
import { canApply, type Applicable, type Writable } from '../kinds/kind.ts';
import { itemPath } from '../sync/workspace.ts';
import { page } from './page.ts';
const yesNo = (value: boolean) => (value ? 'yes' : 'no');

/** Create and update use apply; removal uses delete. */
export function capabilityTable(command: CommandUnknownOpts): string {
  const rows = command.commands.map((child) => {
    const kind = kinds.find((k) => k.name === child.name())!;
    return [
      [
        kind.name,
        ...child.registeredArguments.map((arg) =>
          arg.required ? `<${arg.name()}>` : `[${arg.name()}]`
        )
      ].join(' '),
      'yes',
      yesNo(kind.write?.canCreate === true),
      yesNo(canApply(kind)),
      yesNo(kind.write?.canDelete === true),
      [
        command.name() === 'get' ? child.summary() : '',
        kind.brief,
        kind.write?.usesSsh === true ? 'needs SSH' : '',
        kind.write?.note ?? ''
      ]
        .filter(Boolean)
        .join('; ') || '-'
    ];
  });
  const header = ['Kind', 'Get', 'Create', 'Update', 'Delete', 'Notes'];
  const widths = header
    .slice(0, -1)
    .map((_, column) =>
      Math.max(header[column]!.length, ...rows.map((row) => row[column]!.length))
    );
  const line = (cells: readonly string[]) => {
    const prefix = widths.map((width, i) => cells[i]!.padEnd(width) + ' ').join('');
    return (
      prefix +
      wrapText(cells.at(-1)!, 80 - prefix.length).replaceAll('\n', '\n' + ' '.repeat(prefix.length))
    );
  };
  return [line(header), ...rows.map(line)].join('\n');
}

export function pullHelp(name: SyncKind) {
  const { sync, write, get, singleton } = syncKind(name);
  const id = write.exampleId;
  const command = `hactl sync pull ${name}${singleton ? '' : ` ${id}`}`;
  const details = [
    singleton
      ? `No ID. Inspect with hactl get ${name}. Unconfigured: not_found.`
      : `ID: ${get.idBrief}. List with hactl get ${name}. Several IDs are pulled together or not at all. An unavailable item fails with not_found. Without IDs, refreshes the ones already tracked.`,
    `Path: ${itemPath(name, id)} in the sync workspace (see hactl sync --help). ${sync.representation}`,
    'Prints a JSON array of { kind, id, operation, local, remote } for what changed and records the exported hash in hactl-lock.json. Review files for credentials before sharing them.',
    sync.tracking &&
      'Requires a registry entry. Pull follows renames by registry ID. Resolve an occupied destination first, even with --force. Rename in HA, not via entityId in the file.',
    sync.keep
      ? write.canCreate
        ? `A missing locked file blocks push. Use hactl sync forget ${name} to stop tracking without changing HA.`
        : 'Sync never creates or deletes these records. A missing locked file blocks push.'
      : 'Removing a locked item from the workspace can delete it in HA on push.'
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    brief: singleton ? `Export ${name} to the workspace` : `Export ${name} items to the workspace`,
    fullDescription: page({
      showGlobalOptions: true,
      examples: [`${command} --dry-run`, command],
      notice: `Local changes only. ${write.usesSsh ? 'Requires SSH.' : 'Use an admin token for stored configuration.'}`,
      details: `--dry-run prints the same rows without writing. See hactl sync pull --help.\n\n${details}`,
      recovery:
        'Local edits cause conflict. Move the edited item outside the workspace and retry. Use --force only to discard those edits.',
      related: 'Review with git diff and hactl sync push --dry-run before pushing.'
    })
  };
}

export const impactHelp = `--dry-run --references adds impact for removals or ID changes. targets lists old {kind, id} identities. references lists surviving consumers by kind, id and path, with target and literal or template evidence. coverage reports projected documents, complete, unresolvedTemplates and skipped reasons. Unknown identities limit coverage. See hactl related --help for source limits.

This extra deployed scan needs admin access and reads packages over configured SSH. Failed reads abort. No matches do not prove safety. Findings are advisory, separate from issues; no references are rewritten.`;

export function deleteHelp({ name, write, get }: Writable) {
  return page({
    notice: `${write.usesSsh ? 'Requires SSH.' : 'Use an admin token.'} Without --dry-run this removes the item without confirmation.`,
    examples: [`hactl delete ${name} ${write.exampleId} --dry-run --references`],
    details: `${get.idBrief} from hactl get ${name}. ${write.deleteHelp ?? ''}

Preview returns operation, kind, id, live hash, diff and issues. Pass the hash to --if-hash to block a changed target with conflict. An unguarded missing item fails with not_found. Success returns operation, kind, id and verified: true after checking absence. No backup is kept.

${impactHelp}`,
    recovery: `On conflict or an uncertain result, check hactl get ${name} before retrying. Preview again before using a new hash.`
  });
}

export function applyHelp({ name, write, singleton, canRename }: Applicable) {
  const { input, canCreate, exampleId } = write;
  const argument = input.type === 'dir' ? `--dir ./${exampleId}` : '--file item.yaml';
  const suffix = singleton ? '' : ` ${exampleId}`;
  const example = `hactl apply ${name}${suffix} ${argument} --dry-run`;
  const sample =
    input.type === 'file'
      ? `\n\nFor an existing item, start with hactl get ${name}${suffix} --config > item.yaml. Edit the complete document and preview: omitted settings reset. To guard the write, replace --dry-run with --if-hash followed by the preview hash.\n\nitem.yaml\n${input.example
          .split('\n')
          .map((line) => `  ${line}`)
          .join('\n')}`
      : '';
  const details = `${singleton ? 'No ID. Inspect with' : 'ID:'} hactl get ${name}. ${write.help}${sample}

Preview: operation, kind, id, live hash (if present), diff, issues and any validation errors. Nothing is written.

Write: operation, kind, id, verified and the resulting hash.`;
  return {
    brief: `Apply ${name}: ${canCreate ? 'create, ' : ''}update`,
    fullDescription: page({
      examples: [canRename ? `${example} --references` : example],
      notice:
        input.type === 'source'
          ? 'Requires SSH. Replaces the entire source file.'
          : write.usesSsh
            ? 'Requires SSH. A mirror removes omitted files.'
            : 'Use an admin token. Without --dry-run this changes Home Assistant.',
      details: canRename ? `${details}\n\n${impactHelp}` : details,
      recovery: `A stale --if-hash blocks changes with conflict. Inspect the current ${name}, reconcile edits and preview again before using a new hash.`,
      related: `See hactl apply --help for shared checks and failures.${write.canDelete ? ` For removal see hactl delete ${name} --help.` : ''}`
    })
  };
}
