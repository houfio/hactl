import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createLineRedactor,
  redactData,
  redactFields,
  redactState,
  redactText,
  collectSecrets,
  hasRedactionPlaceholder,
  hideSecrets,
  hideServiceCodes,
  hideStates,
  redactionBlockerLines,
  redactionBlockers
} from '../src/redact.ts';
import { Secret } from '../src/secret.ts';

const data = (value: unknown) => redactData(value);
const hidden = 'REDACTED';

test('redaction placeholders are distinct tokens in decoded config text and keys', () => {
  assert.equal(
    hasRedactionPlaceholder({ alias: 'UNREDACTED', description: 'REDACTED_copy' }),
    false
  );
  assert.equal(hasRedactionPlaceholder({ alias: 'éREDACTED' }), false);
  assert.equal(hasRedactionPlaceholder({ headers: ['Authorization: Bearer REDACTED'] }), true);
  assert.equal(hasRedactionPlaceholder({ value: '\nREDACTED' }), true);
  assert.equal(hasRedactionPlaceholder({ REDACTED: 'value' }), true);
});

test('redactionBlockers reports the leaf paths and reasons, without values', () => {
  const token = new Secret('own-token');
  const found = redactionBlockers(
    {
      action: [{ data: { url: 'https://u:p@host/' } }],
      password: 'hunter2',
      note: 'mentions own-token',
      mark: 'a REDACTED value',
      plain: 'fine',
      count: 3
    },
    token
  );
  assert.deepEqual(found, [
    { path: 'action[0].data.url', reason: 'credential-like text' },
    { path: 'password', reason: 'credential field' },
    { path: 'note', reason: 'the context token' },
    { path: 'mark', reason: 'redaction placeholder' }
  ]);
  assert.equal(JSON.stringify(found).includes('hunter2'), false);
  assert.deepEqual(redactionBlockers({ ok: 'plain', n: 1, off: false }, token), []);
});

test('redactionBlockers counts a credential-shaped key at its own path', () => {
  const token = new Secret('own-token');
  assert.deepEqual(redactionBlockers({ 'uses own-token': 'x', nested: { ok: 1 } }, token), [
    { path: 'uses own-token', reason: 'the context token' }
  ]);
});

test('a placeholder under a credential key reports the placeholder', () => {
  assert.deepEqual(redactionBlockers({ password: 'REDACTED' }), [
    { path: 'password', reason: 'redaction placeholder' }
  ]);
});

test('redactionBlockerLines reports line numbers and reasons', () => {
  const token = new Secret('own-token');
  const text = 'fine\npassword=hunter2\nuses own-token\nmarked REDACTED\nstill fine';
  assert.deepEqual(redactionBlockerLines(text, token), [
    { line: 2, reason: 'credential-like text' },
    { line: 3, reason: 'the context token' },
    { line: 4, reason: 'redaction placeholder' }
  ]);
  assert.deepEqual(redactionBlockerLines('all fine\n', token), []);
});

test('a redacted span covering several lines reports the file without a line', () => {
  const token = new Secret('split\nsecret');
  assert.deepEqual(redactionBlockerLines('uses split\nsecret here', token), [
    { reason: 'the context token' }
  ]);
});

test('credential names in any spelling, and plurals but not counts', () => {
  assert.deepEqual(data({ accessToken: 'a', 'API-Key': 'b', client_secret: 'c' }), {
    accessToken: hidden,
    'API-Key': hidden,
    client_secret: hidden
  });
  assert.deepEqual(data({ access_tokens: ['abc'], api_keys: ['def'], max_tokens: 4096 }), {
    access_tokens: hidden,
    api_keys: hidden,
    max_tokens: 4096
  });
  const plain = { token_type: 'x', code_format: 'number', spinning: 'yes' };
  assert.deepEqual(data(plain), plain);
});

test('whole values are hidden, flags and entity id keys are not', () => {
  assert.deepEqual(data({ secrets: { a: 1 }, password_set: true, pin: '', token: null }), {
    secrets: hidden,
    password_set: true,
    pin: '',
    token: null
  });
  assert.deepEqual(data({ 'todo.password_resets': { items: [], password: 'x' } }), {
    'todo.password_resets': { items: [], password: hidden }
  });
});

test('credentials in URLs', () => {
  assert.equal(data('rtsp://admin:hunter2@192.0.2.1/stream'), 'rtsp://REDACTED@192.0.2.1/stream');
  assert.equal(
    data('/api/camera_proxy/camera.door?token=abc&width=10'),
    '/api/camera_proxy/camera.door?token=REDACTED&width=10'
  );
  assert.equal(data('see /api/webhook/f3a9c1, now'), 'see /api/webhook/REDACTED, now');
  assert.equal(data('/api/tts_proxy/ab12.mp3'), '/api/tts_proxy/REDACTED');
  assert.equal(data('https://x/bot12:AbC-d/send'), 'https://x/botREDACTED/send');
  assert.equal(
    data('https://x/cb#access_token=abc&sig=d'),
    'https://x/cb#access_token=REDACTED&sig=REDACTED'
  );
});

test('credentials recognizable by shape, and the context token', () => {
  assert.equal(data('Bearer abc.def'), 'Bearer REDACTED');
  assert.equal(data('jwt eyJhbGci.eyJzdWIi.sig_1 end'), 'jwt REDACTED end');
  assert.equal(data('code MT:Y.K9042C00KA0648G00 ok'), 'code REDACTED ok');
  assert.equal(data('WIFI:T:WPA;S:home;P:hunter2;;'), 'WIFI:T:WPA;S:home;P:REDACTED;;');
  assert.equal(data('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----'), hidden);
  assert.equal(
    redactData('got zz-own-token here', new Secret('zz-own-token')),
    'got REDACTED here'
  );
});

test('encoded URL parameter names and complete credential path segments are redacted', () => {
  assert.equal(
    data('https://x/cb?access%5Ftoken=abc&width=10#%73%69%67=def'),
    'https://x/cb?access%5Ftoken=REDACTED&width=10#%73%69%67=REDACTED'
  );
  assert.equal(data('https://x/cb?bad%ZZ=ok&token=abc'), 'https://x/cb?bad%ZZ=ok&token=REDACTED');
  assert.equal(data('see /api/webhook/ab!c:d,ef, now'), 'see /api/webhook/REDACTED, now');
  assert.equal(data('/api/tts_proxy/a+b@c.mp3?lang=en'), '/api/tts_proxy/REDACTED?lang=en');
});

test('a webhook ID in Markdown is recognized when rendered on its own', () => {
  const link = '[x](https://ha.example/api/webhook/ab(!c:d)ef).';
  const secrets = collectSecrets([stateOf('sensor.link', link)]);
  assert.equal(hideSecrets('ab(!c:d)ef', secrets), hidden);
  assert.equal(data(link), '[x](https://ha.example/api/webhook/REDACTED).');
});

test('a credential path nested in a query value preserves the following parameter', () => {
  assert.equal(
    data('https://ha.example/view?path=/api/webhook/ab!c:d&mode=preview'),
    'https://ha.example/view?path=/api/webhook/REDACTED&mode=preview'
  );
  assert.equal(data('/api/webhook/ab&mode=preview'), '/api/webhook/REDACTED');
});

test('credential paths in nested JSON preserve the escaped closing quote', () => {
  const log = JSON.stringify({ event: JSON.stringify({ url: '/api/tts_proxy/ab!c:d.mp3' }) });
  assert.equal(
    redactText(log),
    JSON.stringify({ event: JSON.stringify({ url: '/api/tts_proxy/REDACTED' }) })
  );
});

test('escaped parentheses inside Markdown credential IDs do not end the segment', () => {
  const markdown = '[x](https://ha.example/api/webhook/ab\\(secret\\)tail)';
  assert.equal(redactText(markdown), '[x](https://ha.example/api/webhook/REDACTED)');
});

test('JSON-escaped quotes terminate a path even without an opening quote', () => {
  assert.equal(
    redactText(String.raw`/api/webhook/ab\" following text`),
    String.raw`/api/webhook/REDACTED\" following text`
  );
});

test('a credential path at the end of a nested JSON message preserves later fields', () => {
  const log = JSON.stringify({
    event: JSON.stringify({ message: 'calling /api/webhook/ab!c:d', status: 'ready' })
  });
  assert.equal(
    redactText(log),
    JSON.stringify({
      event: JSON.stringify({ message: 'calling /api/webhook/REDACTED', status: 'ready' })
    })
  );
});

test('JSON-escaped whitespace terminates a credential path', () => {
  for (const separator of ['\n', '\r', '\t']) {
    assert.equal(
      redactText(JSON.stringify({ message: '/api/tts_proxy/ab!c:d.mp3' + separator + 'next' })),
      JSON.stringify({ message: '/api/tts_proxy/REDACTED' + separator + 'next' })
    );
  }
});

test('query syntax in a Markdown label does not split the credential ID', () => {
  assert.equal(
    redactText('[query?x=y](https://ha.example/api/webhook/ab&mode=tail)'),
    '[query?x=y](https://ha.example/api/webhook/REDACTED)'
  );
});

test('values named in text', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['password=hunter2, user=anna', 'password=REDACTED, user=anna'],
    ["{'access_token': 'two words'}", "{'access_token': 'REDACTED'}"],
    ['{"password": "a\\"b"}', '{"password": "REDACTED"}'],
    ['{\\"password\\": \\"x y\\"}', '{\\"password\\": \\"REDACTED\\"}'],
    ["tokens: ['abc', 'def'] done", 'tokens: REDACTED done'],
    ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: REDACTED'],
    ['error: password: hunter2', 'error: password: REDACTED'],
    ['max_tokens=4096', 'max_tokens=4096'],
    ['Invalid password for user anna', 'Invalid password for user anna']
  ];
  for (const [input, expected] of cases) {
    assert.equal(redactText(input), expected, input);
  }
});

test('secret entity states', () => {
  assert.equal(redactState('input_text.alarm', '1234', { mode: 'password' }), hidden);
  assert.equal(redactState('sensor.guest_wifi_password', 'hunter2', {}), hidden);
  assert.equal(redactState('text.front_door_pin', '1234', {}), hidden);
  assert.equal(redactState('sensor.guest_wifi_password', 'unavailable', {}), 'unavailable');
  assert.equal(redactState('sensor.used_tokens', '12', {}), '12');
  assert.equal(redactState('sensor.spin', '3', {}), '3');
  assert.equal(redactState('sensor.password_age', '3', {}), '3');
  assert.equal(redactState('lock.secret_door', 'locked', {}), 'locked');
});

const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj';

test('records are split into lines without color codes', () => {
  assert.deepEqual(createLineRedactor()(['\x1b[33mfirst\nsecond\x1b[0m', 'third\n']), [
    'first',
    'second',
    'third'
  ]);
});

test('a private key arriving one line at a time stays hidden', () => {
  const redact = createLineRedactor();
  const out = [
    'key: -----BEGIN PRIVATE KEY-----',
    body,
    'c2hvcnQ=',
    '-----END PRIVATE KEY-----',
    'after'
  ].flatMap((line) => redact([line]));
  assert.deepEqual(out, ['key: REDACTED', hidden, hidden, hidden, 'after']);
});

test('a tail starting inside a private key hides its material', () => {
  assert.deepEqual(
    createLineRedactor()(['c2hvcnQ=', '-----END PRIVATE KEY-----', 'after'])[0],
    hidden
  );
  const redact = createLineRedactor();
  const streamed = [body, 'c2hvcnQ=', '-----END PRIVATE KEY-----'].flatMap((line) =>
    redact([line])
  );
  assert.deepEqual(streamed.slice(0, 2), [hidden, hidden]);
});

const stateOf = (entity_id: string, state: string, attributes: Record<string, unknown> = {}) => ({
  entity_id,
  state,
  attributes
});

test('collects every value that states and attributes hide', () => {
  const secrets = collectSecrets([
    stateOf('input_text.alarm', 'hunter2', { mode: 'password' }),
    stateOf('sensor.door_pin', 'unavailable'),
    stateOf('camera.door', 'idle', {
      access_token: 'abc123',
      entity_picture: '/api/camera_proxy/camera.door?token=pic456',
      stream: 'rtsp://admin:s3cret@192.0.2.1/x',
      secrets: { code: 98_765, set: true },
      friendly_name: 'Door'
    })
  ]);
  assert.deepEqual([...secrets].sort(), [
    '98765',
    'abc123',
    'admin:s3cret',
    'hunter2',
    'pic456',
    's3cret'
  ]);
});

test('hides known secrets inside text, numbers, keys and structures', () => {
  const secrets = new Set(['hunter2', 'ter2abc', 'hunter2long', '12', '98765']);
  assert.equal(hideSecrets('code is hunter2', secrets), 'code is REDACTED');
  assert.equal(hideSecrets('hunter2abc!', secrets), 'REDACTED!');
  assert.equal(hideSecrets('hunter2long', secrets), 'REDACTED');
  assert.equal(hideSecrets('12', secrets), 'REDACTED');
  assert.equal(hideSecrets('at 12:00', secrets), 'at 12:00');
  assert.deepEqual(hideSecrets({ hunter2: [98_765, 5, true, null] }, secrets), {
    REDACTED: ['REDACTED', 5, true, null]
  });
});

test('hideStates hides the state of every state object, nested or listed', () => {
  const trigger = {
    trigger: {
      to_state: {
        entity_id: 'input_text.alarm',
        state: 'hunter2',
        attributes: { mode: 'password' }
      }
    },
    steps: [
      {
        entity_id: 'sensor.guest_wifi_password',
        state: 'letmein',
        attributes: {}
      }
    ]
  };
  assert.deepEqual(hideStates(trigger), {
    trigger: {
      to_state: {
        entity_id: 'input_text.alarm',
        state: 'REDACTED',
        attributes: { mode: 'password' }
      }
    },
    steps: [
      {
        entity_id: 'sensor.guest_wifi_password',
        state: 'REDACTED',
        attributes: {}
      }
    ]
  });
});

test('hideStates leaves other objects and empty states alone', () => {
  const value = {
    entity_id: 'input_text.alarm',
    state: 'hunter2'
  };
  assert.deepEqual(hideStates(value), value);
  const unavailable = {
    entity_id: 'input_text.alarm',
    state: 'unavailable',
    attributes: { mode: 'password' }
  };
  assert.deepEqual(hideStates(unavailable), unavailable);
});

test('hideServiceCodes hides code in recorded service-call data only', () => {
  const step = {
    result: {
      params: {
        domain: 'alarm_control_panel',
        service: 'alarm_disarm',
        service_data: { code: '1234', entity_id: 'alarm_control_panel.home' }
      }
    }
  };
  assert.deepEqual(hideServiceCodes(step), {
    result: {
      params: {
        domain: 'alarm_control_panel',
        service: 'alarm_disarm',
        service_data: { code: 'REDACTED', entity_id: 'alarm_control_panel.home' }
      }
    }
  });
  const elsewhere = { code: '1234', service_data: { code: '1234' } };
  assert.deepEqual(hideServiceCodes(elsewhere), elsewhere);
});

test('redactFields applies redactText to the named string fields', () => {
  const value = {
    error: 'login failed for password=hunter2',
    templateErrors: ['key api_key=abc123 missing'],
    path: 'action/0'
  };
  assert.deepEqual(redactFields(value, new Set(['error', 'templateErrors'])), {
    error: 'login failed for password=REDACTED',
    templateErrors: ['key api_key=REDACTED missing'],
    path: 'action/0'
  });
});

test('the trace pipeline hides states, codes, secrets and credential text', () => {
  const secrets = collectSecrets([stateOf('input_text.alarm', 'hunter2', { mode: 'password' })]);
  const token = new Secret('tok-own');
  const run = {
    steps: [
      {
        path: 'action/0',
        result: {
          params: { service_data: { code: '1234', message: 'armed with hunter2' } }
        },
        variables: {
          trigger: {
            to_state: {
              entity_id: 'input_text.alarm',
              state: 'hunter2',
              attributes: { mode: 'password' }
            }
          }
        },
        error: 'login failed for password=hunter2 with tok-own'
      }
    ]
  };
  const output = redactData(
    redactFields(
      hideSecrets(hideStates(hideServiceCodes(run)), secrets, token),
      new Set(['error']),
      token
    ),
    token
  );
  assert.deepEqual(output, {
    steps: [
      {
        path: 'action/0',
        result: {
          params: { service_data: { code: 'REDACTED', message: 'armed with REDACTED' } }
        },
        variables: {
          trigger: {
            to_state: {
              entity_id: 'input_text.alarm',
              state: 'REDACTED',
              attributes: { mode: 'password' }
            }
          }
        },
        error: 'login failed for password=REDACTED with REDACTED'
      }
    ]
  });
});

test('the logbook pipeline hides messages and states judged by current attributes', () => {
  const secrets = collectSecrets([stateOf('input_text.alarm', 'hunter2', { mode: 'password' })]);
  const entry = {
    entity: 'input_text.alarm',
    state: redactState('input_text.alarm', 'earlier-value', { mode: 'password' }),
    message: 'alarm set to hunter2'
  };
  const output = redactData(
    redactFields(hideSecrets(entry, secrets), new Set(['message'])),
    undefined
  );
  assert.deepEqual(output, {
    entity: 'input_text.alarm',
    state: 'REDACTED',
    message: 'alarm set to REDACTED'
  });
});
