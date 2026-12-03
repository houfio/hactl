import { stripVTControlCharacters } from 'node:util';
import type { Secret } from './secret.ts';

const hidden = 'REDACTED';

const endings = /(?:token|apikey|accesskey|privatekey|networkkey|psk)$/;
const words = /password|passwd|secret|passcode|pairing|discriminator/;
const exact = /^(?:pwd|pin|pincode|usercode|authorization|cookie|webhookid|authsig)$/;
const stateEndings = new RegExp(`${endings.source}|(?:${words.source})$`);
const parameterNames = /^(?:auth|key|code|sig|signature)$/;
const entityId = /^[a-z0-9_]+\.[a-z0-9_]+$/;

type Credential = 'one' | 'many' | undefined;

const normalize = (name: string) => name.toLowerCase().replace(/[_-]/g, '');

/** `many` is a plural such as `max_tokens`, under which a number is only a count. */
function credential(name: string): Credential {
  const plain = normalize(name);
  if (endings.test(plain) || words.test(plain) || exact.test(plain)) {
    return 'one';
  }
  const single = plain.slice(0, -1);
  return plain.endsWith('s') && (endings.test(single) || exact.test(single)) ? 'many' : undefined;
}

const isCount = (value: string) => /^\d+(?:\.\d+)?$/.test(value);

const keyLabel = '[A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----';
const keyBegin = new RegExp(`-----BEGIN ${keyLabel}`);
const keyEnd = new RegExp(`-----END ${keyLabel}`);
const keyBlock = new RegExp(`-----BEGIN ${keyLabel}[\\s\\S]*?(?:-----END ${keyLabel}|$)`, 'g');

const parameter = /([?&#;])([^=&#?;\s"'<>/]+)=([^&#\s"'<>]+)/g;

/** The rules that hold for any string: URLs, and credentials recognizable by their shape. */
function redactString(input: string, token: Secret | undefined): string {
  const literal = token?.reveal();
  const text = literal ? input.replaceAll(literal, hidden) : input;
  return text
    .replace(keyBlock, hidden)
    .replace(/\b(Bearer)([ \t]+)[A-Za-z0-9._~+/=-]+/gi, `$1$2${hidden}`)
    .replace(/eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, hidden)
    .replace(/\bMT:[0-9A-Z.*-]{5,}/g, hidden)
    .replace(
      /(WIFI:(?:(?:\\.|[^\\;\n])*;)*?P:)(?:\\.|[^\\;\n"'])+/g,
      (_, start: string) => `${start}${hidden}`
    )
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s?#"'<>]+@/gi, `$1${hidden}@`)
    .replace(/(\/api\/(?:webhook|tts_proxy)\/)[A-Za-z0-9_.~%-]+/g, `$1${hidden}`)
    .replace(/(\/bot)\d+:[A-Za-z0-9_-]+/g, `$1${hidden}`)
    .replace(parameter, (match, separator: string, name: string, value: string) => {
      const kind = credential(name);
      const secret =
        kind === 'one' ||
        (kind === 'many' && !isCount(value)) ||
        parameterNames.test(normalize(name));
      return secret ? `${separator}${name}=${hidden}` : match;
    });
}

// A name, possibly quoted or escaped as in JSON inside a string, then `=` or `:`.
const assignment = /(?<![A-Za-z0-9_-])([A-Za-z][A-Za-z0-9_-]*)(?:\\*["'])?[ \t]*[:=][ \t]*/g;

/** The end of the bracketed value opening at `start`, or the end of the text. */
function closingBracket(text: string, start: number): number {
  let depth = 0;
  for (let index = start; index < text.length; index++) {
    const character = text.charAt(index);
    if (character === '[' || character === '{') {
      depth++;
    } else if (character === ']' || character === '}') {
      depth--;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  return text.length;
}

/** The part of `text` to hide for a value starting at `start`. */
function valueRange(text: string, start: number, name: string): [number, number] {
  const rest = text.slice(start);
  const quoted = /^[bru]?(\\*)(["'])/.exec(rest);
  if (quoted !== null) {
    const [open, escapes = '', quote = ''] = quoted;
    const from = start + open.length;
    const close = `${escapes}${quote}`;
    let to = text.indexOf(close, from);
    // Inside plain quotes, a quote after a backslash does not close them.
    if (escapes === '') {
      while (to > from && text.charAt(to - 1) === '\\') {
        to = text.indexOf(close, to + 1);
      }
    }
    return [from, to === -1 ? text.length : to];
  }
  if (rest.startsWith('{') || rest.startsWith('[')) {
    return [start, closingBracket(text, start)];
  }
  if (normalize(name) === 'authorization') {
    const scheme = /^(?:Digest[ \t].*|(?:Basic|Bearer|Token|ApiKey)[ \t]+[^\s,&)\]}]+)/i.exec(rest);
    if (scheme !== null) {
      return [start, start + scheme[0].length];
    }
  }
  return [start, start + (/^[^\s,&)\]}]*/.exec(rest)?.[0].length ?? 0)];
}

/** Redacts free text, such as a log line or an error message. */
export function redactText(input: string, token?: Secret): string {
  const text = redactString(input, token);
  let result = '';
  let done = 0;
  for (const match of text.matchAll(assignment)) {
    const [whole, name = ''] = match;
    const kind = credential(name);
    if (kind === undefined || match.index < done) {
      continue;
    }
    const [from, to] = valueRange(text, match.index + whole.length, name);
    const value = text.slice(from, to);
    if (value === '' || value.startsWith('=') || (kind === 'many' && isCount(value))) {
      continue;
    }
    result += `${text.slice(done, from)}${hidden}`;
    done = to;
  }
  return result + text.slice(done);
}

/** Redacts structured data from HA: whole values under credential keys, and every string. */
export function redactData(value: unknown, token?: Secret): unknown {
  if (typeof value === 'string') {
    return redactString(value, token);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactData(item, token));
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]: [string, unknown]) => {
      const kind = entityId.test(key) ? undefined : credential(key);
      // Booleans and empty values say whether something is set, not what it is.
      const secret =
        kind !== undefined &&
        item !== null &&
        item !== undefined &&
        item !== '' &&
        typeof item !== 'boolean' &&
        !(kind === 'many' && typeof item === 'number');
      return [redactString(key, token), secret ? hidden : redactData(item, token)];
    })
  );
}

/** The state to print for an entity, hidden when the entity holds a credential. */
export function redactState(
  id: string,
  state: string,
  attributes: Readonly<Record<string, unknown>> | undefined
): string {
  if (state === '' || state === 'unknown' || state === 'unavailable') {
    return state;
  }
  if (attributes?.['mode'] === 'password') {
    return hidden;
  }
  const [domain, object = ''] = id.split('.');
  if (domain !== 'sensor' && domain !== 'text' && domain !== 'input_text') {
    return state;
  }
  const parts = object.split('_');
  // Each run of trailing words, so `front_door_pin` ends in `pin` and `spin` does not.
  const tails = parts.map((_, index) => parts.slice(index).join(''));
  const endsInName = (tail: string) => stateEndings.test(tail) || exact.test(tail);
  if (tails.some(endsInName)) {
    return hidden;
  }
  const plural = tails.some((tail) => tail.endsWith('s') && endsInName(tail.slice(0, -1)));
  return plural && !isCount(state) ? hidden : state;
}

const keyBody = /^\s*[A-Za-z0-9+/=]+\s*$/;
// A full line of a PEM body, told apart from hashes by having both cases and a digit.
const fullKeyLine = /^\s*(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z0-9+/]{60,}={0,2}\s*$/;
// Bounds a block whose end never comes, so a followed log does not stay hidden.
const maxKeyLines = 200;

/**
 * Redacts log lines in order, remembering a private key block across calls. Color codes are
 * removed first, and an element spanning several lines becomes that many.
 */
export function createLineRedactor(token?: Secret): (records: readonly string[]) => string[] {
  let keyLines = 0;
  let afterKeyLine = false;

  const redactLine = (line: string): string => {
    if (keyLines > 0) {
      const end = keyEnd.exec(line);
      if (end === null) {
        keyLines = keyLines < maxKeyLines ? keyLines + 1 : 0;
        return hidden;
      }
      keyLines = 0;
      return `${hidden}${redactText(line.slice(end.index + end[0].length), token)}`;
    }
    const begin = keyBegin.exec(line);
    if (begin !== null && !keyEnd.test(line.slice(begin.index))) {
      keyLines = 1;
      return `${redactText(line.slice(0, begin.index), token)}${hidden}`;
    }
    // Key material whose start was cut off.
    const body = fullKeyLine.test(line) || (afterKeyLine && keyBody.test(line));
    afterKeyLine = body;
    return body ? hidden : redactText(line, token);
  };

  return (records) => {
    const lines = records.flatMap((record) =>
      stripVTControlCharacters(record)
        .replace(/\r?\n$/, '')
        .split(/\r?\n/)
    );
    const cut = new Set<number>();
    const orphan = lines.findIndex((line) => keyEnd.test(line) || keyBegin.test(line));
    if (keyLines === 0 && orphan !== -1 && !keyBegin.test(lines[orphan] ?? '')) {
      for (let index = orphan - 1; index >= 0 && keyBody.test(lines[index] ?? ''); index--) {
        cut.add(index);
      }
    }
    return lines.map((line, index) => {
      const redacted = redactLine(line);
      return cut.has(index) ? hidden : redacted;
    });
  };
}
