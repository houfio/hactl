# redaction Specification

## Purpose
Keeps credentials held by a Home Assistant instance, and hactl's own token, out of everything hactl prints.

## Requirements

### Requirement: Everything from the instance is redacted
Every value hactl prints that comes from the instance or its host SHALL be redacted: `get` and `call` output including names, labels, states and response data, log lines, rendered templates and their warnings, and error messages and hints carrying their text. A hidden part is replaced by `REDACTED`. There SHALL be no way to turn this off. Entity, device, area and service ids are never redacted, except where rendered text holds a secret value within one.

#### Scenario: Error message
- **WHEN** HA rejects a call with a message containing `https://u:p@host/`
- **THEN** the `ha_error` message shows `https://REDACTED@host/`

#### Scenario: State
- **WHEN** an entity's state is a URL with `?token=abc`
- **THEN** `get entities` and `call` print it with `?token=REDACTED`

#### Scenario: Id naming a credential
- **WHEN** the user runs `hactl get entities lock.secret_door`
- **THEN** its `id` is printed unchanged

### Requirement: Credential names
A name SHALL count as a credential name when, ignoring case, `_` and `-`, it ends in `token`, `apikey`, `accesskey`, `privatekey`, `networkkey` or `psk`; contains `password`, `passwd`, `secret`, `passcode`, `pairing` or `discriminator`; or is `pwd`, `pin`, `pincode`, `usercode`, `authorization`, `cookie`, `webhookid` or `authsig`. The plural of a name that these match only at its end or as a whole counts too, but a number under such a plural stays, as it is a count.

#### Scenario: Spellings
- **WHEN** data has keys `accessToken`, `API-Key` and `client_secret`
- **THEN** all three values are hidden

#### Scenario: Plurals
- **WHEN** data has `access_tokens: ["abc"]` and `api_keys: ["def"]`
- **THEN** both values are hidden

#### Scenario: Count
- **WHEN** data has `max_tokens: 4096`
- **THEN** it is printed as `4096`

#### Scenario: Not a credential
- **WHEN** data has keys `token_type`, `code_format` and `spinning`
- **THEN** their values are printed

### Requirement: Values under credential names
In structured data, the whole value under a key that is a credential name SHALL be hidden, whatever its type. Booleans, `null` and empty strings SHALL stay, as they only say whether something is set. A key that is an entity id is not a credential name.

#### Scenario: Camera
- **WHEN** the user runs `hactl get entities camera.door`
- **THEN** `access_token` is `REDACTED`, as is the `token` parameter of `entity_picture`

#### Scenario: Nested value
- **WHEN** response data has `secrets: { a: 1 }`
- **THEN** it is printed as `secrets: "REDACTED"`

#### Scenario: Response keyed by entity id
- **WHEN** response data is keyed by `todo.password_resets`
- **THEN** that value is printed, redacted by these same rules inside

#### Scenario: Flag
- **WHEN** data has `password_set: true`
- **THEN** it is printed as `true`

### Requirement: Credentials in URLs
In every string, these parts of URLs and paths SHALL be hidden: a user name and password; a query or fragment parameter that is a credential name or is `auth`, `key`, `code`, `sig` or `signature`; the id after `/api/webhook/`; the file name after `/api/tts_proxy/`; and a bot token in a `/bot<id>:<token>` path.

#### Scenario: User and password
- **WHEN** a string holds `rtsp://admin:hunter2@192.0.2.1/stream`
- **THEN** it is printed as `rtsp://REDACTED@192.0.2.1/stream`

#### Scenario: Relative URL
- **WHEN** a string is `/api/camera_proxy/camera.door?token=abc&width=10`
- **THEN** only `abc` is hidden

#### Scenario: Webhook
- **WHEN** a log line names `/api/webhook/f3a9c1`
- **THEN** it shows `/api/webhook/REDACTED`

### Requirement: Credentials recognizable by shape
In every string, these SHALL be hidden wherever they appear: the value after `Bearer`, a JSON Web Token, a private key block, a Matter setup payload starting with `MT:`, the password in a `WIFI:` setup string, and the literal token of the active context.

#### Scenario: Bearer token
- **WHEN** a log line holds `Bearer abc.def`
- **THEN** it shows `Bearer REDACTED`

#### Scenario: Own token
- **GIVEN** the instance logged the context's token without any label
- **WHEN** the user runs `hactl logs`
- **THEN** the token does not appear

#### Scenario: Private key across lines
- **WHEN** a private key block spans several log lines, also arriving one at a time
- **THEN** none of the key material is printed

### Requirement: Credentials named in text
In log lines, rendered templates, their warnings and error messages, the value following a credential name SHALL also be hidden when written as `name=value`, `name: value` or with the name and value quoted, as in JSON or a Python dictionary. A quoted or bracketed value is hidden whole; an `Authorization` value includes its scheme; otherwise it ends at whitespace, a comma, `&` or a closing bracket.

#### Scenario: Assignment
- **WHEN** a log line holds `password=hunter2, user=anna`
- **THEN** it shows `password=REDACTED, user=anna`

#### Scenario: Quoted
- **WHEN** a log line holds `{'access_token': 'two words'}`
- **THEN** it shows `{'access_token': 'REDACTED'}`

#### Scenario: Bracketed
- **WHEN** a log line holds `tokens: ['abc', 'def'] done`
- **THEN** it shows `tokens: REDACTED done`

#### Scenario: Header
- **WHEN** a log line holds `Authorization: Basic dXNlcjpwYXNz`
- **THEN** neither `Basic` nor the encoded value is shown

#### Scenario: Mention without a value
- **WHEN** a log line says `Invalid password for user anna`
- **THEN** it is printed unchanged

### Requirement: Secret entity states
An entity's state SHALL be hidden when its `mode` attribute is `password`, or when it is a `sensor`, `text` or `input_text` whose object id ends in a credential name. The states `unknown`, `unavailable` and empty SHALL stay.

#### Scenario: Password helper
- **GIVEN** `input_text.alarm` has `mode` `password`
- **WHEN** the user runs `hactl get entities input_text.alarm`
- **THEN** its `state` is `REDACTED`

#### Scenario: Named sensor
- **WHEN** `call` changes `sensor.guest_wifi_password`
- **THEN** its new state is printed as `REDACTED`

### Requirement: Secret values in rendered text
In a rendered template, its warnings and its error messages, every value that these rules hide in the instance's states and attributes SHALL be hidden wherever it appears. A value shorter than 4 characters SHALL be hidden only when it is a whole value of the result. When those values cannot be read, nothing SHALL be rendered.

#### Scenario: Password helper
- **GIVEN** `input_text.alarm` has `mode` `password` and state `hunter2`
- **WHEN** the user runs `hactl template "code is {{ states('input_text.alarm') }}"`
- **THEN** it prints `code is REDACTED`

#### Scenario: Attribute
- **GIVEN** `camera.door` has the attribute `access_token` `abc123`
- **WHEN** the user runs `hactl template "{{ state_attr('camera.door', 'access_token') }}"`
- **THEN** it prints `REDACTED`

#### Scenario: Error message
- **GIVEN** HA's rendering error quotes a secret state
- **WHEN** the command fails
- **THEN** the message shows `REDACTED` in its place

#### Scenario: Values cannot be read
- **WHEN** reading the states fails
- **THEN** the command fails and HA is not asked to render

### Requirement: Rendered structures
When a rendered template is a list or object, it SHALL also be redacted as structured data.

#### Scenario: Credential key
- **WHEN** the template is `{{ {"password": "x1"} }}`
- **THEN** the printed `password` is `REDACTED`

### Requirement: Diagnostics outputs are redacted
`hactl get integrations`, `hactl get repairs` and `hactl diagnose` SHALL redact all instance-derived values (entry titles, error reasons, repair placeholders, related data, log lines and error messages) under the shared redaction rules, with no way to turn redaction off.

#### Scenario: Redacted reason in diagnostics
- **GIVEN** a config entry's `reason` contains `https://u:hunter2@broker.example/`
- **WHEN** the user runs `hactl diagnose --integration mqtt`
- **THEN** the printed `reason` shows `https://REDACTED@broker.example/`

### Requirement: Configuration checks are redacted
The errors and warnings of a configuration check SHALL be redacted as free text, wherever hactl prints them: in the `config_invalid` message and in the `warnings` output.

#### Scenario: Configuration error
- **WHEN** HA reports a configuration error quoting `password: hunter2`
- **THEN** the `config_invalid` message shows `password: REDACTED`

#### Scenario: Configuration warning
- **WHEN** HA warns about an option and quotes `https://u:p@host/`
- **THEN** `warnings` shows `https://REDACTED@host/`

### Requirement: Discovery outputs are redacted
`hactl overview`, `hactl search` and `hactl related` SHALL redact all instance-derived values (names, states, integration error reasons, repair placeholders and hints) under the shared redaction rules, with no way to turn redaction off.

#### Scenario: Redacted state in search
- **GIVEN** an entity's state is `https://u:p@host/feed`
- **WHEN** the user runs `hactl search feed`
- **THEN** the matching result shows `https://REDACTED@host/feed`
