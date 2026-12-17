import type { Command } from '@commander-js/extra-typings';
import { printJson, type HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { renderTemplate, renderSeconds, answerMs } from '../operations/template.ts';

export function addTemplateCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('template')
    .summary('Render a Jinja template on Home Assistant')
    .configureHelp(
      page({
        examples: [
          `hactl template "{{ states('sensor.outside_temperature') }}"`,
          `hactl template - < sensor.jinja`
        ],
        details: `Read a template from the argument or use - for stdin. Empty input is invalid. Templates cannot call services.

Output: a string is printed as text with a final newline if needed. An empty
string prints nothing. Other results, such as a number, boolean, list or
object, print as JSON.

Warnings, such as an undefined variable, go to standard error as
\`warning: <message>\` without changing the exit code. A template that cannot be
rendered fails ha_error. Variables an automation or script would supply, such
as trigger, are not defined here. Stand in for them with {% set %}.

hactl asks Home Assistant to finish within ${renderSeconds} seconds. A reported
render timeout, no reply within ${answerMs / 1000} seconds, or no result within
${answerMs / 1000} seconds of acknowledgement fails timeout. An expensive
template slows Home Assistant while it runs.

Results print as Home Assistant renders them; a template that reads states can
print their values, credentials included.`
      })
    )
    .argument('<template>', 'Jinja template, or - for standard input')
    .action(async (argument) => {
      const template = argument === '-' ? await ctx.readStdin() : argument;
      const { result, warnings } = await renderTemplate(ctx, template);
      for (const warning of warnings) {
        ctx.process.stderr.write(`warning: ${warning}\n`);
      }
      if (typeof result !== 'string') {
        printJson(ctx, result);
      } else if (result !== '') {
        ctx.process.stdout.write(result.endsWith('\n') ? result : `${result}\n`);
      }
    });
}
