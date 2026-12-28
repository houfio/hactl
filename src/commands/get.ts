import { type Command, Option } from '@commander-js/extra-typings';
import { capabilityTable } from '../cli/capabilities.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { positiveInteger } from '../cli/flags.ts';
import { page } from '../cli/page.ts';
import type { ListFlags } from '../core/list.ts';
import { kinds } from '../kinds/index.ts';
import type { KindGet, ResourceFilter } from '../kinds/kind.ts';
import { getResource } from '../operations/get.ts';

export function addGetCommand(parent: Command, ctx: HactlContext) {
  const group = parent
    .command('get')
    .summary('List, inspect and export resources')
    .configureHelp(
      page({
        examples: ['hactl get entity --limit 5', 'hactl get automation --help'],
        index: capabilityTable,
        details: `Singletons take no ID and return one object. For collections:
Without an ID: JSON summaries sorted by id, by entity for automations, scripts
and scenes, or in HA's order for media. Use --limit for a shorter list or --count for a total.
Where available, --search matches all words across fields, ignoring case.
It combines with filters before counting or limiting. For ranked hits across
collections, use hactl search.
With an ID: one JSON object or not_found. Neither list option accepts an ID.

For JSON-compatible documents, add --config to an ID to export editable JSON.
Use get package <id> --source for exact YAML. Neither creates a lock or files.

Use hactl search to find IDs and hactl related to follow links. Zones are
entities: hactl get entity --domain zone. Stored editor configs need an admin
token. Components and packages require SSH. See hactl apply <kind> --help for edits or
hactl delete <kind> --help for removal.`
      })
    );
  for (const { name, write, singleton, withReader } of kinds)
    withReader(
      <F extends ListFlags, I extends { readonly id?: string | undefined }>(
        spec: KindGet<F, I>
      ) => {
        const file = write?.input.type === 'file' ? write : undefined;
        const run = getResource(name, spec, file);
        const command = group
          .command(name)
          .summary(spec.brief)
          .configureHelp(
            page({
              examples: spec.examples ?? ['hactl get ' + name],
              notice: spec.notice,
              details:
                file && !singleton
                  ? `${spec.help}\n\nUse --config with one ID and no other options for editable JSON. Requires access to the stored configuration. Missing items fail with not_found and read-only items with conflict. No lock is created. Review for secrets before sharing.`
                  : spec.help
            })
          );
        if (spec.groupOptions) command.optionsGroup('Editable configuration:');
        if (file)
          command.option('--config', 'Print editable JSON for apply --file, without tracking it');
        if (singleton) {
          command.action(async (flags) => printJson(ctx, await run(ctx, flags as F, singleton.id)));
          return;
        }
        if (spec.groupOptions) command.optionsGroup('Selection:');
        for (const [key, f] of Object.entries(
          (spec.flags ?? {}) as Record<string, ResourceFilter>
        )) {
          const flag = key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
          const value = f.type === 'switch' ? '' : ` <${f.type === 'text' ? f.placeholder : key}>`;
          const option = new Option(`--${flag}${value}`, f.brief);
          if (f.type === 'choice') option.choices([...f.values]);
          command.addOption(option);
        }
        if (spec.groupOptions) command.optionsGroup('Output:');
        command
          .argument('[' + (spec.idPlaceholder ?? 'id') + ']', spec.idBrief)
          .option(
            '--limit <items>',
            'Print at most this many items (positive whole number)',
            positiveInteger('--limit')
          )
          .option('--count', 'Print {"count": n} instead of the items')
          .action(async (id, flags) => {
            const result = await run(ctx, flags as F, id);
            if ('source' in flags && flags.source && typeof result === 'string')
              ctx.process.stdout.write(result);
            else printJson(ctx, result);
          });
      }
    );
}
