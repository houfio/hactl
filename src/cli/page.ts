import { Help, type CommandUnknownOpts, type HelpConfiguration } from '@commander-js/extra-typings';
import { wrapText } from '../core/util.ts';

export const workflow = {
  explore: 'Explore (read only)',
  investigate: 'Troubleshoot (read only)',
  write: 'Change Home Assistant',
  local: 'Manage locally'
} as const;

function childIndex(command: CommandUnknownOpts, helper: Help) {
  const terms = command.commands.map((child) => helper.subcommandTerm(child));
  const width = Math.max(...terms.map((term) => term.length));
  return command.commands
    .map((child, i) => helper.formatItem(terms[i]!, width, child.summary(), helper))
    .join('\n');
}

export function page({
  examples,
  notice,
  details,
  recovery,
  related,
  index = childIndex,
  showGlobalOptions = false
}: {
  examples: readonly string[];
  notice?: string | undefined;
  details: string;
  recovery?: string;
  related?: string;
  index?: typeof childIndex;
  showGlobalOptions?: boolean;
}): HelpConfiguration {
  return {
    helpWidth: 80,
    showGlobalOptions,
    commandDescription: (command) =>
      [
        command.summary(),
        notice && wrapText(notice, 80),
        `Examples\n${examples.map((line) => `  ${line}`).join('\n')}`
      ]
        .filter(Boolean)
        .join('\n\n'),
    formatHelp(command, helper) {
      const intro = helper.commandDescription(command);
      const navigation = command.commands.length
        ? `Commands (add --help to any command below)\n${index(command, helper)}`
        : '';
      const reference = [
        `Output and behaviour\n${details
          .trim()
          .split('\n\n')
          .map((block) =>
            /^ +\S/m.test(block)
              ? helper.boxWrap(block, 80)
              : wrapText(block.replace(/\s+/g, ' '), 80)
          )
          .join('\n\n')}`,
        recovery && `Recovery\n${wrapText(recovery, 80)}`,
        related && `Related commands\n${wrapText(related, 80)}`
      ]
        .filter(Boolean)
        .join('\n\n');
      // Hide the duplicate list only while rendering; suggestions need visible commands.
      const syntax = new Help();
      syntax.helpWidth = 80;
      syntax.showGlobalOptions = showGlobalOptions;
      syntax.visibleCommands = () => [];
      syntax.commandDescription = () => [intro, navigation].filter(Boolean).join('\n\n');
      return syntax.formatHelp(command, syntax) + `\n${reference}\n`;
    }
  };
}
