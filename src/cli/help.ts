import { ExitCode, type Command, type StricliIntegration } from '@stricli/core';
import { wrapText } from '../core/util.ts';
import { isApplyKind, writableKind, isSyncKind } from '../kinds/index.ts';
import { applyHelp, pullHelp } from './capabilities.ts';
import type { HactlContext } from './context.ts';
import { errorMeanings } from './diagnostics.ts';

const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function helpRow(label: string, description: string) {
  const width = 26;
  const indent = ' '.repeat(width);
  const key = `  ${label}`;
  const prefix = key.length > width - 2 ? `${key}\n${indent}` : key.padEnd(width);
  return (
    prefix +
    wrapText(description, 80 - width)
      .split('\n')
      .join(`\n${indent}`)
  );
}

type Parameters = Command<HactlContext>['parameters'];

function synopsis({ positional, flags }: Parameters) {
  const args =
    positional?.kind === 'array'
      ? [`<${positional.parameter.placeholder}>...`]
      : (positional?.parameters ?? []).map((arg) =>
          arg.optional ? `[${arg.placeholder}]` : `<${arg.placeholder}>`
        );
  if (flags && Object.keys(flags).length) args.push('[options]');
  return args.join(' ');
}

function options({ flags, positional }: Parameters, hidden: boolean, allowed?: readonly string[]) {
  const lines = [];
  if (!allowed && positional) {
    const args = positional.kind === 'tuple' ? positional.parameters : [positional.parameter];
    for (const arg of args) lines.push(helpRow(arg.placeholder ?? 'argument', arg.brief));
  }
  for (const [name, flag] of Object.entries(flags ?? {})) {
    if ((flag.hidden && !hidden) || (allowed && !allowed.includes(name))) continue;
    const value =
      flag.kind === 'parsed'
        ? ` <${flag.placeholder ?? 'value'}>`
        : flag.kind === 'enum'
          ? ` <${flag.values.join('|')}>`
          : '';
    const fallback =
      'default' in flag && flag.default !== undefined ? ` (default: ${String(flag.default)})` : '';
    lines.push(helpRow(`--${kebab(name)}${value}`, flag.brief + fallback));
  }
  return lines.length ? `Arguments and options\n${lines.join('\n')}` : '';
}

export function helpIntegration(hidden = false): StricliIntegration<HactlContext> {
  return {
    flag: {
      global: true,
      defaultForRouteMap: !hidden,
      hidden,
      aliases: [hidden ? 'H' : 'h'],
      brief: 'Show help',
      run(app, { result: { target, prefix, unprocessedInputs }, additionalFlags }) {
        const path = prefix.join(' ');
        const sections: string[] = [];
        if (target === app.root) {
          sections.push(
            `${path} <command> [options] - ${target.brief}`,
            target.fullDescription ?? ''
          );
          sections.push(
            hidden
              ? 'Error codes\n' +
                  Object.entries(errorMeanings)
                    .map(([code, meaning]) => helpRow(code, meaning))
                    .join('\n')
              : 'For error codes and their meanings: hactl --help-all'
          );
        } else if ('getAllEntries' in target) {
          const children = target.getAllEntries().filter((e) => hidden || !e.hidden);
          sections.push(
            target.brief,
            `Usage: ${path} <command> [options]\nSee ${path} <command> --help for details.`,
            children
              .map((e) => helpRow(`${path} ${e.name['convert-camel-to-kebab']}`, e.target.brief))
              .join('\n'),
            target.fullDescription ?? ''
          );
        } else {
          const [name] = unprocessedInputs;
          if (
            (path === 'hactl apply' || path === 'hactl sync pull') &&
            name !== undefined &&
            !name.startsWith('-')
          ) {
            const apply = path === 'hactl apply';
            const page = apply
              ? isApplyKind(name)
                ? applyHelp(writableKind(name))
                : undefined
              : isSyncKind(name)
                ? pullHelp(name)
                : undefined;
            if (!page) {
              this.process.stderr.write(
                `usage_error: ${JSON.stringify(name)} is not a ${apply ? 'writable' : 'syncable'} kind\nhint: See ${path} --help.\n`
              );
              this.process.exitCode = ExitCode.InvalidArgument;
              return;
            }
            sections.push(page.text, options(target.parameters, hidden, page.flags));
          } else {
            sections.push(
              target.brief,
              `Usage: ${path} ${synopsis(target.parameters)}`.trimEnd(),
              target.fullDescription ?? '',
              options(target.parameters, hidden)
            );
          }
        }
        const global = additionalFlags
          .filter((flag) => hidden || !flag.hidden)
          .map((flag) =>
            [...(flag.aliases ?? []).map((alias) => `-${alias}`), `--${kebab(flag.name)}`].join(
              ', '
            )
          );
        sections.push(global.join('    '));
        this.process.stdout.write(sections.filter(Boolean).join('\n\n') + '\n');
      }
    }
  };
}
