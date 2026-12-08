import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { HactlContext } from '../context.ts';
import { UsageError } from '../errors.ts';
import { isNotFound } from '../json-file.ts';
import { errorMessage } from '../util.ts';

export async function readJsonInput(context: HactlContext, path: string, parseHint: string) {
  let text: string;
  try {
    text =
      path === '-' ? await context.readStdin() : await readFile(resolve(context.cwd, path), 'utf8');
  } catch (exc) {
    throw new UsageError(
      isNotFound(exc)
        ? `file "${path}" does not exist`
        : `cannot read "${path}": ${errorMessage(exc)}`
    );
  }
  const source = path === '-' ? 'standard input' : `"${path}"`;
  try {
    const data: unknown = JSON.parse(text);
    return { source, data };
  } catch {
    throw new UsageError(`${source} is not valid JSON: ${parseHint}`);
  }
}
