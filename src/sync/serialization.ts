import { Document, Scalar, parse, visit } from 'yaml';
import type { PresentLive } from '../apply/types.ts';
import { HaError } from '../core/errors.ts';
import type { Syncable } from '../kinds/index.ts';
import { scrubText, type Redactor } from '../local/secret.ts';

const headerMark = '# hactl:';

export function headerText(kind: Syncable, live: PresentLive): string | undefined {
  if (!('header' in kind.sync) || kind.sync.header === undefined) {
    return undefined;
  }
  const text = kind.sync
    .header(live)
    ?.replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text === '' ? undefined : text;
}

export function pulledText(kind: Syncable, live: PresentLive, secrets: Redactor): string {
  if (kind.write.input.type === 'source') {
    if (typeof live.form !== 'string' || scrubText(live.form, secrets) !== live.form)
      throw new HaError(`Cannot export ${kind.name} source unchanged`);
    return live.form;
  }
  const header = headerText(kind, live);
  const body = serializeForm(kind.write.exported?.(live.form) ?? live.form);
  return scrubText(header === undefined ? body : `${headerMark} ${header}\n${body}`, secrets);
}

/** Rewrites only the first line, so a matching file keeps every other byte. */
export function refreshHeader(
  text: string,
  header: string | undefined,
  secrets: Redactor
): string | undefined {
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const nl = text.indexOf('\n', start);
  const end = nl === -1 ? text.length : nl;
  const crlf = end > start && text[end - 1] === '\r';
  const first = text.slice(start, crlf ? end - 1 : end);
  const eol = nl === -1 ? '' : crlf ? '\r\n' : '\n';
  const rest = nl === -1 ? '' : text.slice(nl + 1);
  const line = header === undefined ? undefined : scrubText(`${headerMark} ${header}`, secrets);
  let next: string;
  if (first.startsWith(headerMark)) {
    next =
      line === undefined ? text.slice(0, start) + rest : text.slice(0, start) + line + eol + rest;
  } else if (line === undefined) {
    return;
  } else {
    next = `${text.slice(0, start)}${line}${eol === '' ? '\n' : eol}${text.slice(start)}`;
  }
  return next === text ? undefined : next;
}

/** Whether YAML 1.1 or 1.2 reads the string as another value; silent as `parse` warns on `!foo`. */
function ambiguousString(value: string): boolean {
  try {
    return (
      parse(value, { version: '1.1', logLevel: 'silent' }) !== value ||
      parse(value, { logLevel: 'silent' }) !== value
    );
  } catch {
    return true;
  }
}

/** File text with ambiguous single-line strings double-quoted. */
function serializeForm(form: unknown): string {
  const doc = new Document(form);
  visit(doc, {
    Scalar: (_key, node) => {
      if (
        typeof node.value === 'string' &&
        !node.value.includes('\n') &&
        ambiguousString(node.value)
      ) {
        node.type = Scalar.QUOTE_DOUBLE;
      }
    }
  });
  return doc.toString({ lineWidth: 0 });
}
