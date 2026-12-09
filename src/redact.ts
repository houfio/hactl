import { stripVTControlCharacters } from 'node:util';
import { HactlError } from './errors.ts';
import type { Secret } from './secret.ts';
import { isObject } from './util.ts';

const hidden = 'REDACTED';

const placeholder = new RegExp(`(?<![\\p{L}\\p{N}_])${hidden}(?![\\p{L}\\p{N}_])`, 'u');

export function hasRedactionPlaceholder(value: unknown): boolean {
  if (typeof value === 'string') return placeholder.test(value);
  if (Array.isArray(value)) return value.some(hasRedactionPlaceholder);
  return (
    isObject(value) &&
    Object.entries(value).some(
      ([key, item]) => placeholder.test(key) || hasRedactionPlaceholder(item)
    )
  );
}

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
const credentialPath = /\/api\/(?:webhook|tts_proxy)\//g;
const wordBoundary = /[\s"'<>]/;

function pathCredentialEnd(text: string, path: number, start: number): number {
  let word = path;
  while (word > 0 && !wordBoundary.test(text.charAt(word - 1))) {
    word--;
  }
  const prefix = text.slice(word, path);
  const markdown = prefix.lastIndexOf('](');
  const destination = markdown === -1 ? prefix : prefix.slice(markdown + 2);
  const queryValue = /[?#][^?#]*=/.test(destination);
  let depth = 0;
  for (const [char] of destination.matchAll(/\\.|[()]/g)) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;
  }
  for (let i = start; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '\\') {
      let next = i + 1;
      while (text.charAt(next) === '\\') {
        next++;
      }
      const escaped = text.charAt(next);
      if (/["nrt]/.test(escaped)) {
        return i;
      }
      if (/\s/.test(escaped)) {
        return next;
      }
      i = next;
    } else if (
      wordBoundary.test(char) ||
      '/?#'.includes(char) ||
      (char === '&' && queryValue) ||
      (char === ',' && /\s/.test(text.charAt(i + 1)))
    ) {
      return i;
    } else if (markdown !== -1) {
      if (char === ')' && depth === 0) {
        return i;
      }
      depth += char === '(' ? 1 : char === ')' ? -1 : 0;
    }
  }
  return text.length;
}

function redactCredentialPaths(text: string, hide: (secret: string) => string): string {
  let redacted = '';
  let cursor = 0;
  for (const match of text.matchAll(credentialPath)) {
    if (match.index < cursor) {
      continue;
    }
    const start = match.index + match[0].length;
    const end = pathCredentialEnd(text, match.index, start);
    if (end > start) {
      redacted += text.slice(cursor, start) + hide(text.slice(start, end));
      cursor = end;
    }
  }
  return redacted + text.slice(cursor);
}

function decodeParameterName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/**
 * The rules that hold for any string: URLs, and credentials recognizable by their shape.
 * `found` receives each part that gets hidden.
 */
function redactString(
  input: string,
  token: Secret | undefined,
  found?: (secret: string) => void
): string {
  const literal = token?.reveal();
  const text = literal ? input.replaceAll(literal, hidden) : input;
  const hide = (secret: string) => {
    found?.(secret);
    return hidden;
  };
  const hideAfter = (_: string, start: string, secret: string) => `${start}${hide(secret)}`;
  const shaped = text
    .replace(keyBlock, hide)
    .replace(/\b(Bearer[ \t]+)([A-Za-z0-9._~+/=-]+)/gi, hideAfter)
    .replace(/eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, hide)
    .replace(/\bMT:[0-9A-Z.*-]{5,}/g, hide)
    .replace(/(WIFI:(?:(?:\\.|[^\\;\n])*;)*?P:)((?:\\.|[^\\;\n"'])+)/g, hideAfter)
    .replace(
      /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s?#"'<>]+)@/gi,
      (_, scheme: string, userinfo: string) => {
        // The password on its own too, as it is the part that grants access.
        const password = userinfo.slice(userinfo.indexOf(':') + 1);
        if (password !== userinfo) {
          found?.(password);
        }
        return `${scheme}${hide(userinfo)}@`;
      }
    );
  return redactCredentialPaths(shaped, hide)
    .replace(/(\/bot)(\d+:[A-Za-z0-9_-]+)/g, hideAfter)
    .replace(parameter, (match, separator: string, name: string, value: string) => {
      const decoded = decodeParameterName(name);
      const kind = credential(decoded);
      const secret =
        kind === 'one' ||
        (kind === 'many' && !isCount(value)) ||
        parameterNames.test(normalize(decoded));
      return secret ? `${separator}${name}=${hide(value)}` : match;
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

/** Whether the whole value under `key` is a credential. */
function secretUnder(key: string, item: unknown): boolean {
  const kind = entityId.test(key) ? undefined : credential(key);
  // Booleans and empty values say whether something is set, not what it is.
  return (
    kind !== undefined &&
    item !== null &&
    item !== undefined &&
    item !== '' &&
    typeof item !== 'boolean' &&
    !(kind === 'many' && typeof item === 'number')
  );
}

export function redactField(key: string, value: unknown): unknown {
  return secretUnder(key, value) ? hidden : value;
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
    Object.entries(value).map(([key, item]: [string, unknown]) => [
      redactString(key, token),
      redactData(redactField(key, item), token)
    ])
  );
}

export type RedactionReason =
  | 'credential field'
  | 'credential-like text'
  | 'the context token'
  | 'redaction placeholder';

export interface RedactionPath {
  readonly path: string;
  readonly reason: RedactionReason;
}

export interface RedactionLine {
  readonly line?: number;
  readonly reason: RedactionReason;
}

const blockerReason = (
  text: string,
  token: Secret | undefined,
  redact: (input: string, token?: Secret) => string
): RedactionReason | undefined => {
  const literal = token?.reveal();
  if (literal !== undefined && literal !== '' && text.includes(literal)) {
    return 'the context token';
  }
  if (placeholder.test(text)) {
    return 'redaction placeholder';
  }
  return redact(text, token) === text ? undefined : 'credential-like text';
};

/** The leaf paths where shared redaction would change `value`, in `configDiff` path format. */
export function redactionBlockers(value: unknown, token?: Secret): RedactionPath[] {
  const found: RedactionPath[] = [];
  const walk = (item: unknown, path: string): void => {
    if (typeof item === 'string') {
      const reason = blockerReason(item, token, redactString);
      if (reason !== undefined) found.push({ path, reason });
      return;
    }
    if (Array.isArray(item)) {
      item.forEach((inner, index) => walk(inner, `${path}[${index}]`));
      return;
    }
    if (!isObject(item)) return;
    for (const [key, inner] of Object.entries(item)) {
      const here = path === '' ? key : `${path}.${key}`;
      const keyReason = blockerReason(key, token, redactString);
      if (keyReason !== undefined) found.push({ path: here, reason: keyReason });
      if (secretUnder(key, inner)) {
        if (keyReason === undefined) {
          const reason =
            typeof inner === 'string' ? blockerReason(inner, token, redactString) : undefined;
          found.push({ path: here, reason: reason ?? 'credential field' });
        }
      } else {
        walk(inner, here);
      }
    }
  };
  walk(value, '');
  return found;
}

/**
 * The 1-based lines where shared redaction would change `text`; when no single
 * line triggers (a redacted span covering several lines), the file without a line.
 */
export function redactionBlockerLines(text: string, token?: Secret): RedactionLine[] {
  const found = text.split('\n').flatMap((line, index) => {
    const reason = blockerReason(line, token, redactText);
    return reason === undefined ? [] : [{ line: index + 1, reason }];
  });
  if (found.length > 0) return found;
  const reason = blockerReason(text, token, redactText);
  return reason === undefined ? [] : [{ reason }];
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

const noValue = new Set(['', 'unknown', 'unavailable']);

/** Adds what `redactData` would hide in `value`; `whole` when all of it is hidden. */
function collect(value: unknown, whole: boolean, found: (secret: string) => void): void {
  if (typeof value === 'string' || typeof value === 'number') {
    if (whole) {
      found(String(value));
    }
    if (typeof value === 'string') {
      redactString(value, undefined, found);
    }
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      collect(item, whole || (!Array.isArray(value) && secretUnder(key, item)), found);
    }
  }
}

/** The values that are hidden in these states and attributes, to hide in text made from them. */
export function collectSecrets(
  states: readonly {
    readonly entity_id: string;
    readonly state: string;
    readonly attributes: Readonly<Record<string, unknown>>;
  }[]
): ReadonlySet<string> {
  const secrets = new Set<string>();
  const found = (secret: string) => {
    if (!noValue.has(secret)) {
      secrets.add(secret);
    }
  };
  for (const { entity_id: id, state, attributes } of states) {
    if (redactState(id, state, attributes) !== state) {
      found(state);
    }
    collect(state, false, found);
    collect(attributes, false, found);
  }
  return secrets;
}

// Shorter values would also match inside unrelated text.
const minInside = 4;

function hideIn(text: string, secrets: ReadonlySet<string>, literal: string | undefined): string {
  if (secrets.has(text)) {
    return hidden;
  }
  // All matches are found first, so overlapping values leave no part behind.
  const ranges: [number, number][] = [];
  const find = (secret: string) => {
    for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) {
      ranges.push([at, at + secret.length]);
    }
  };
  if (literal) {
    find(literal);
  }
  for (const secret of secrets) {
    if (secret !== literal && secret.length >= minInside) {
      find(secret);
    }
  }
  ranges.sort(([a], [b]) => a - b);
  let result = '';
  let end = 0;
  for (const [from, to] of ranges) {
    if (from >= end) {
      result += `${text.slice(end, from)}${hidden}`;
    }
    end = Math.max(end, to);
  }
  return result + text.slice(end);
}

/** Hides known secrets in every string, number and key of `value`. */
export function hideSecrets(value: unknown, secrets: ReadonlySet<string>, token?: Secret): unknown {
  const literal = token?.reveal();
  if (typeof value === 'string') {
    return hideIn(value, secrets, literal);
  }
  if (typeof value === 'number') {
    const shown = hideIn(String(value), secrets, literal);
    return shown === String(value) ? value : shown;
  }
  if (Array.isArray(value)) {
    return value.map((item) => hideSecrets(item, secrets, token));
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]: [string, unknown]) => [
      hideIn(key, secrets, literal),
      hideSecrets(item, secrets, token)
    ])
  );
}

export function redactKnownError(
  error: unknown,
  secrets: ReadonlySet<string>,
  token: Secret
): unknown {
  const clean = (text: string) => redactText(hideIn(text, secrets, token.reveal()), token);
  if (!(error instanceof Error)) {
    return clean(String(error));
  }
  if (error instanceof HactlError && error.hint !== undefined) {
    Object.assign(error, { hint: clean(error.hint) });
  }
  error.message = clean(error.message);
  return error;
}

function isStateObject(value: Readonly<Record<string, unknown>>): value is Readonly<
  Record<string, unknown>
> & {
  entity_id: string;
  state: string;
  attributes: Readonly<Record<string, unknown>>;
} {
  return (
    typeof value['entity_id'] === 'string' &&
    typeof value['state'] === 'string' &&
    typeof value['attributes'] === 'object' &&
    value['attributes'] !== null &&
    !Array.isArray(value['attributes'])
  );
}

/** Replaces the state of every `{ entity_id, state, attributes }` object, as states are printed. */
export function hideStates(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(hideStates);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const object = value as Readonly<Record<string, unknown>>;
  const mapped = Object.fromEntries(
    Object.entries(object).map(([key, item]) => [key, hideStates(item)])
  );
  if (isStateObject(object)) {
    mapped['state'] = redactState(object.entity_id, object.state, object.attributes);
  }
  return mapped;
}

export function hideEditorServiceCodes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(hideEditorServiceCodes);
  if (!isObject(value)) return value;
  const mapped = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, hideEditorServiceCodes(item)])
  );
  const service = value['action'] ?? value['service'];
  if (typeof service === 'string' && /^(?:lock|alarm_control_panel)\./.test(service)) {
    for (const key of ['data', 'data_template']) {
      const data = mapped[key];
      if (isObject(data) && data['code'] != null) mapped[key] = { ...data, code: hidden };
    }
  }
  return mapped;
}

/** Hides `code` in recorded service-call data (`result.params.service_data`), which carries alarm and lock codes. */
export function hideServiceCodes(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(hideServiceCodes);
  }
  if (!isObject(value)) {
    return value;
  }
  const mapped = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, hideServiceCodes(item)])
  );
  const result = isObject(mapped['result']) ? mapped['result'] : undefined;
  const params = isObject(result?.['params']) ? result['params'] : undefined;
  const data = isObject(params?.['service_data']) ? params['service_data'] : undefined;
  if (data !== undefined && 'code' in data && data['code'] !== undefined && data['code'] !== null) {
    return {
      ...mapped,
      result: { ...result, params: { ...params, service_data: { ...data, code: hidden } } }
    };
  }
  return mapped;
}

/** Applies `redactText` to the string leaves under each of `keys`, recursively. */
export function redactFields(value: unknown, keys: ReadonlySet<string>, token?: Secret): unknown {
  const deep = (item: unknown): unknown => {
    if (typeof item === 'string') {
      return redactText(item, token);
    }
    if (Array.isArray(item)) {
      return item.map(deep);
    }
    if (isObject(item)) {
      return Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, deep(inner)]));
    }
    return item;
  };
  if (Array.isArray(value)) {
    return value.map((item) => redactFields(item, keys, token));
  }
  if (!isObject(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      keys.has(key) ? deep(item) : redactFields(item, keys, token)
    ])
  );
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
