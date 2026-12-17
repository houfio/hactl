interface Token {
  text: string;
  offset: number;
}

const helpers = new Set([
  'states',
  'is_state',
  'state_attr',
  'is_state_attr',
  'has_value',
  'config_entry_id',
  'expand'
]);
const entity = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const literal = (value: string) => /^['"]/.test(value) && entity.test(value.slice(1, -1));

/** Tokenize only Jinja regions. Keep quoted strings intact, including delimiter text. */
export function templateEvidence(source: string) {
  const matches: { id: string; form: string; offset: number }[] = [];
  const unresolved: number[] = [];
  const start = /\{[{%#]/g;
  const token = /\s+|[a-zA-Z0-9_]+|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|[\s\S]/y;
  let shadowed = false;
  for (let open = start.exec(source); open; open = start.exec(source)) {
    if (open[0] === '{#') {
      const end = source.indexOf('#}', start.lastIndex);
      if (end < 0) {
        unresolved.push(open.index);
        break;
      }
      start.lastIndex = end + 2;
      continue;
    }
    const end = open[0] === '{{' ? '}}' : '%}';
    const tokens: Token[] = [];
    token.lastIndex = start.lastIndex;
    while (token.lastIndex < source.length && !source.startsWith(end, token.lastIndex)) {
      const part = token.exec(source);
      if (!part || part[0] === "'" || part[0] === '"')
        return { matches, unresolved: [...unresolved, open.index] };
      if (part[0].trim()) tokens.push({ text: part[0], offset: part.index });
    }
    if (token.lastIndex >= source.length) {
      unresolved.push(open.index);
      break;
    }
    start.lastIndex = token.lastIndex + 2;
    const first = tokens[0]?.text === '-' ? 1 : 0;
    const directive = tokens[first]?.text;
    if (end === '%}' && directive === 'raw') {
      const close = /\{%-?\s*endraw\s*-?%\}/g;
      close.lastIndex = start.lastIndex;
      if (!close.exec(source)) {
        unresolved.push(open.index);
        break;
      }
      start.lastIndex = close.lastIndex;
      continue;
    }
    if (
      end === '%}' &&
      ['set', 'for', 'macro', 'with', 'import', 'from'].includes(directive ?? '')
    ) {
      const boundary = tokens.findIndex((t) => ['=', 'in'].includes(t.text));
      if (
        tokens
          .slice(first + 1, boundary < 0 ? undefined : boundary)
          .some((t) => helpers.has(t.text))
      )
        shadowed = true;
    }
    let uncertain =
      end === '%}' && ['import', 'from', 'include', 'extends'].includes(directive ?? '');
    for (const [i, { text, offset }] of tokens.entries()) {
      if (
        [
          'area_entities',
          'device_entities',
          'integration_entities',
          'label_entities',
          'floor_entities',
          'closest',
          'distance',
          'device_id',
          'area_id',
          'area_name',
          'device_attr',
          'is_device_attr'
        ].includes(text) &&
        tokens[i + 1]?.text === '('
      )
        uncertain = true;
      if (!helpers.has(text) || tokens[i - 1]?.text === '.') continue;
      if (shadowed) {
        uncertain = true;
        continue;
      }
      const next = tokens[i + 1]?.text;
      const arg = tokens[i + 2]?.text ?? '';
      if (tokens[i - 1]?.text === '|') {
        const input = tokens[i - 2]?.text ?? '';
        if (literal(input)) matches.push({ id: input.slice(1, -1), form: text, offset });
        else uncertain = true;
      } else if (text === 'expand' && next === '(') {
        let j = i + 2;
        while (j < tokens.length) {
          const item = tokens[j]!;
          const after = tokens[j + 1]?.text;
          if (!literal(item.text) || (after !== ',' && after !== ')')) {
            uncertain = true;
            break;
          }
          matches.push({ id: item.text.slice(1, -1), form: text, offset: item.offset });
          if (after === ')') break;
          j += 2;
        }
      } else if (next === '(' && literal(arg) && [',', ')'].includes(tokens[i + 3]?.text ?? '')) {
        matches.push({ id: arg.slice(1, -1), form: text, offset });
      } else if (text === 'states' && next === '[' && literal(arg) && tokens[i + 3]?.text === ']') {
        matches.push({ id: arg.slice(1, -1), form: 'states[]', offset });
      } else if (
        text === 'states' &&
        next === '.' &&
        tokens[i + 3]?.text === '.' &&
        entity.test(`${arg}.${tokens[i + 4]?.text ?? ''}`) &&
        tokens[i + 5]?.text !== '('
      ) {
        matches.push({ id: `${arg}.${tokens[i + 4]?.text}`, form: 'states.domain.object', offset });
      } else uncertain = true;
    }
    if (uncertain) unresolved.push(open.index);
  }
  return { matches, unresolved };
}
