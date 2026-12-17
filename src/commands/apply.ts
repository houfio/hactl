import type { Command } from '@commander-js/extra-typings';
import { runWrite } from '../apply/apply.ts';
import { applyHelp, capabilityTable, impactHelp } from '../cli/capabilities.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { checkKindHelp, parseHash } from '../cli/flags.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { applicableKinds } from '../kinds/index.ts';

export function addApplyCommand(parent: Command, ctx: HactlContext) {
  const group = parent
    .command('apply')
    .usage('<kind> [id] [options]')
    .optionsGroup('Preview:')
    .option('--dry-run', 'Print the operation, hash, diff, issues and errors without writing')
    .option('--references', 'With --dry-run, inspect references to the old entity ID on rename')
    .optionsGroup('Write guard:')
    .option('--if-hash <sha256>', 'Only write when the live hash still matches', parseHash)
    .optionsGroup('Input:')
    .option('--file <path|->', 'Item as a YAML 1.2 or JSON mapping, or - for stdin')
    .option('--dir <path>', 'Component source directory to mirror')
    .optionsGroup('Write overrides:')
    .option('--allow-unknown-refs', 'Allow missing literal targets for kinds that check references')
    .summary('Create or replace managed configuration')
    .configureHelp(
      page({
        index: capabilityTable,
        notice: 'Most writes require an admin token. No automatic backup. Preview before writing.',
        examples: [
          'hactl apply automation evening --file item.yaml --dry-run',
          'hactl apply entity --help'
        ],
        details: `Use hactl apply <kind> --help for accepted fields, an example and write rules.

Input: use --file (YAML 1.2 or JSON mapping; - reads stdin) or --dir (mirror a component over SSH, removing omitted files). Invalid combinations, duplicate keys, oversized or deeply nested files fail with usage_error before connecting. Custom tags and non-JSON values are rejected except for packages, which preserve source including HA tags over SSH.

Preview: JSON with operation, kind, id, diff and issues. Only validated inputs include "errors". Operations are create, update or noop. The live hash is absent for new items. Diff shows live and local paths or file changes.

Entity renames only: ${impactHelp}

Checks: HA validates automation triggers, conditions and actions and script sequences. The preview lists errors with paths and messages for these kinds. A rejected config blocks writing with config_invalid. Other fields may fail only when written.

Unknown literal references appear in issues as {path, target: {kind, id}} and block writes with not_found unless --allow-unknown-refs is given. Templates and entity keywords all and none are skipped.

Guard: pass the preview hash to --if-hash. A missing or changed target blocks a change with conflict. It does not guard no-ops or prevent edits between the read and write. Hashes use SHA-256 of canonical file JSON, exact package bytes or the sorted component manifest.

Replacement: like sync push, --file describes all managed settings. Omitted optional fields reset, not merge. Export first with hactl get <kind> <id> --config (packages: --source), then edit and preview.

Result: { operation, kind, id, hash, verified: true }. Equal input writes nothing. Changes are read back; mismatches fail with ha_error. Component and package changes add restartRequired without restarting HA.

Removal: use hactl delete <kind> <id> --dry-run to preview removal from HA. Use sync forget to drop a local file and lock entry without changing HA.`
      })
    );
  checkKindHelp(group, 'apply');
  group.action(() => {
    throw new UsageError('apply requires a kind', 'See hactl apply --help.');
  });
  for (const kind of applicableKinds) {
    const { name, write, singleton } = kind;
    const { brief, fullDescription } = applyHelp(kind);
    const command = group.command(name).summary(brief).configureHelp(fullDescription);
    // The parent parses flags on either side of the kind; show only relevant options here.
    for (const option of group.options) {
      const key = option.attributeName();
      if (
        key === 'dryRun' ||
        (key === 'references' && kind.canRename) ||
        key === 'ifHash' ||
        key === (write.input.type === 'dir' ? 'dir' : 'file') ||
        (key === 'allowUnknownRefs' && write.checksReferences)
      )
        command.addOption(option);
    }
    async function execute(id: string) {
      printJson(ctx, await runWrite(ctx, group.opts(), name, id));
    }
    if (singleton) command.action(() => execute(singleton.id));
    else command.argument('<id>', 'Item ID').action(execute);
  }
}
