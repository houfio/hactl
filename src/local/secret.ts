import { inspect } from 'node:util';

const redacted = '<redacted>';
export const hidden = 'REDACTED';

/** A token that never shows its value when printed, serialized or inspected. Only `reveal()` returns it. */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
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

/** Replaces exact occurrences of the token's value with `REDACTED`. */
export function scrubText(text: string, token: Secret): string {
  const literal = token.reveal();
  return literal === '' ? text : text.replaceAll(literal, hidden);
}

/** Byte-level {@link scrubText}, for files that may not hold UTF-8 text. */
export function scrubBytes(bytes: Buffer, token: Secret): Buffer {
  const literal = Buffer.from(token.reveal(), 'utf8');
  if (literal.length === 0) return bytes;
  const parts: Buffer[] = [];
  let cursor = 0;
  for (let at = bytes.indexOf(literal, cursor); at !== -1; at = bytes.indexOf(literal, cursor)) {
    parts.push(bytes.subarray(cursor, at), Buffer.from(hidden, 'utf8'));
    cursor = at + literal.length;
  }
  return parts.length === 0 ? bytes : Buffer.concat([...parts, bytes.subarray(cursor)]);
}
