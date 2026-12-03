# Proposal

## Why

Much of what Home Assistant knows has no `hactl` command: floors, labels, zones, which entities an integration owns, or any filtered or searched list. HA's templates can read all of it without changing anything, so one command closes many gaps at once.

## What Changes

- New `hactl template <template>`: renders a Jinja template on the instance and prints the result.
- Rendering is read-only, so it can be allowed for an agent without allowing service calls.
- Rendered output is free text, so redaction also hides the secret values the instance holds, wherever they appear in it.
- The `timeout` error code also covers a template that HA does not answer in time.

## Capabilities

### New Capabilities
- `templates`: rendering a template on an instance.

### Modified Capabilities
- `redaction`: covers rendered templates and their errors, and hides known secret values in them.
- `connections`: a slow template is a `timeout`, and a non-admin refusal is not a rejected token.

## Impact

- New `src/commands/template.ts`; `src/app.ts`, `src/errors.ts`, `src/ha.ts` (POST), `src/redact.ts`, README.
- Home Assistant: `POST /api/template` and `GET /api/states`. The token must belong to an admin.
- No new dependencies.
