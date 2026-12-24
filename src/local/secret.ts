import { inspect } from 'node:util';

const redacted = '<redacted>';
const hidden = 'REDACTED';

/** A token that never shows its value when printed, serialized or inspected. Only `reveal()` returns it. */
export class Secret {
  readonly #value: string;
  readonly #literals: string[];

  constructor(value: string, related: readonly Secret[] = []) {
    this.#value = value;
    this.#literals = [...new Set([value, ...related.flatMap((secret) => secret.#literals)])]
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
  }

  scrub<T>(value: T, replace: (value: T, literal: string) => T): T {
    return this.#literals.reduce(replace, value);
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return redacted;
  }

  toJSON(): string {
    return redacted;
  }

  [inspect.custom](): string {
    return redacted;
  }
}

/** Can redact secrets from output, but not reveal them. */
export type Redactor = Pick<Secret, 'scrub'>;

/** Replaces exact occurrences of the secrets' values with `REDACTED`. */
export function scrubText(text: string, secrets: Redactor): string {
  return secrets.scrub(text, (line, literal) => line.replaceAll(literal, hidden));
}

/** Byte-level {@link scrubText}, for files that may not hold UTF-8 text. */
export function scrubBytes(bytes: Buffer, secrets: Redactor): Buffer {
  return secrets.scrub(bytes, replaceBytes);
}

function replaceBytes(bytes: Buffer, value: string): Buffer {
  const literal = Buffer.from(value, 'utf8');
  const parts: Buffer[] = [];
  let cursor = 0;
  for (let at = bytes.indexOf(literal, cursor); at !== -1; at = bytes.indexOf(literal, cursor)) {
    parts.push(bytes.subarray(cursor, at), Buffer.from(hidden, 'utf8'));
    cursor = at + literal.length;
  }
  return parts.length === 0 ? bytes : Buffer.concat([...parts, bytes.subarray(cursor)]);
}
