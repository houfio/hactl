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

### Requirement: Traces, logbook and history are redacted
Every value printed by `hactl traces`, `hactl logbook` and `hactl history` SHALL be redacted under the shared redaction rules with no way to turn redaction off: credential patterns in trace errors, template errors and logbook messages; known secret values from current states and attributes (`hideSecrets`, aborting before querying if states cannot be read); and full `redactData` with the active token.

#### Scenario: Trace variable
- **WHEN** a trace step's variables hold `api_key: "abc"`
- **THEN** `hactl traces` prints it as `api_key: "REDACTED"`

#### Scenario: Trace error
- **WHEN** a trace step's `error` says `login failed for password=hunter2`
- **THEN** it shows `password=REDACTED`

#### Scenario: Trace variable from a secret
- **GIVEN** `input_text.alarm` has `mode` `password` and state `hunter2`
- **WHEN** a trace step set a variable to `hunter2` from that helper
- **THEN** `hactl traces` prints the variable as `REDACTED`

#### Scenario: Logbook message from a secret
- **GIVEN** `input_text.alarm` has `mode` `password` and state `hunter2`
- **WHEN** a logbook message written by an automation says `alarm set to hunter2`
- **THEN** `hactl logbook` prints `alarm set to REDACTED`

#### Scenario: States cannot be read
- **WHEN** reading `get_states` fails before querying traces, logbook or history
- **THEN** the command fails and no trace, logbook or history entry is printed

### Requirement: Secret states in traces, the logbook and history
A state object in a trace, with `entity_id`, `state` and `attributes`, SHALL have its state hidden as an entity's state is. A logbook or history entry's `state` (and a logbook cause's `state`) SHALL be hidden when the entity's state would be hidden now, judged by its current attributes, also when the recorded value differs from the current one.

#### Scenario: Old password value in logbook or history
- **GIVEN** `input_text.alarm` has `mode` `password`
- **WHEN** the logbook or history holds an earlier value of `input_text.alarm`
- **THEN** `hactl logbook` and `hactl history` print that entry's `state` as `REDACTED`

#### Scenario: Named sensor
- **WHEN** the logbook or history holds a change of `sensor.guest_wifi_password`
- **THEN** its `state` is printed as `REDACTED`

### Requirement: Service-call codes in traces
In a trace, the value of a `code` key in the data of a service call that a step recorded SHALL be hidden, as such calls carry alarm and lock codes.

#### Scenario: Alarm code
- **WHEN** a run called `alarm_control_panel.alarm_disarm` with `code` `1234`
- **THEN** `hactl traces` prints that step's `code` as `REDACTED`

### Requirement: Watch streams are redacted line by line
Every NDJSON line printed by `hactl watch` (state values, changed attributes, event payloads, and error messages) SHALL be redacted under the shared redaction rules before writing, with no way to turn redaction off.

#### Scenario: Redacted password state in watch
- **GIVEN** `input_text.alarm` has `mode: "password"` and changes to `hunter2`
- **WHEN** `hactl watch --entity input_text.alarm --count 1` observes the change
- **THEN** the emitted NDJSON line shows `state: "REDACTED"`

### Requirement: Config workflow outputs are redacted and backups exclude the active token
`hactl get automations|scripts|scenes`, `hactl apply` and `hactl rollback` SHALL redact all instance-derived values printed to stdout or stderr under the shared redaction rules. Local backup files under `$XDG_STATE_HOME/hactl/backups/` store the raw pre-edit config with mode `0600` for lossless rollback and are never printed unredacted; if a pre-edit config contains the active `hactl` token literally, `apply` SHALL refuse to write the backup or mutate HA, failing with `ha_error`.

#### Scenario: Redacted automation config output
- **GIVEN** an automation config contains a webhook URL with `?token=abc`
- **WHEN** the user runs `hactl get automations evening_lights`
- **THEN** stdout shows `?token=REDACTED`

#### Scenario: Active token refused in backup
- **GIVEN** an existing automation config literally contains the active `hactl` bearer token
- **WHEN** the user runs `hactl apply automation evening_lights --file auto.json`
- **THEN** it fails with `ha_error`, writes no backup file, and does not modify HA

### Requirement: Snapshot and diff outputs and files are redacted
Every snapshot written to stdout or `--out <path>` and every diff printed by `hactl diff` SHALL be redacted under the shared redaction rules before writing, with no way to turn redaction off.

#### Scenario: Redacted snapshot file
- **GIVEN** `camera.door` has attribute `access_token: "secret123"`
- **WHEN** the user runs `hactl snapshot --attributes --out /tmp/s.json`
- **THEN** `/tmp/s.json` stores `access_token: "REDACTED"`
