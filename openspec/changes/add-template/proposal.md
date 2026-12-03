# Proposal

## Why

Automations, scripts, template sensors and dashboards are full of Jinja, and `hactl` cannot show what an expression returns on the instance. Writing or debugging one needs another tool.

## What Changes

- New `hactl template <template>`: renders a Jinja template on the instance and prints the result, to try it before putting it in the configuration.
- `hactl template -` reads the template from standard input, for multi-line templates and files.
- HA's warnings, such as an undefined variable, are shown, so a mistake does not pass as an empty result.
- Rendering only reads, so it can be allowed for an agent without allowing `call`.
- Rendered output can be free text, so redaction also hides the secret values the instance holds, wherever they appear in it.
- The `timeout` error code also covers a template that takes too long.

## Capabilities

### New Capabilities
- `templates`: rendering a template on an instance.

### Modified Capabilities
- `queries`: the top-level help names `template` among the commands that only read.
- `redaction`: covers rendered templates, their warnings and errors, and hides known secret values in them.
- `connections`: a template that takes too long is a `timeout`.

## Impact

- New `src/commands/template.ts`; `src/app.ts`, `src/context.ts` (standard input), `src/errors.ts`, `src/redact.ts`, `src/ws.ts`, README.
- Home Assistant: the `render_template` and `get_states` WebSocket commands. No admin token needed.
- No new dependencies.
