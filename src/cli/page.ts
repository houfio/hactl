import { wrapText } from '../core/util.ts';

export function page({
  examples,
  notice,
  details
}: {
  examples: readonly string[];
  notice?: string | undefined;
  details: string;
}) {
  const reference = details
    .trim()
    .split('\n\n')
    .map((block) => (/^ +\S/m.test(block) ? block : wrapText(block.replace(/\s+/g, ' '), 80)));
  return [
    notice && wrapText(notice, 80),
    `Examples\n${examples.map((line) => `  ${line}`).join('\n')}`,
    ...reference
  ]
    .filter(Boolean)
    .join('\n\n');
}
