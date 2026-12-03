# Tasks

## 1. Redaction

- [ ] 1.1 Add to `src/redact.ts` the collection of secret values from states and their replacement in text; verify the "Secret values in rendered text" scenarios, short values and overlapping values in `tests/redact.test.ts`

## 2. Command

- [ ] 2.1 Add an authenticated POST to `src/ha.ts` with the token only in the header, no redirects and `timeout` after 10 seconds; verify in `tests/ha.test.ts`, including a 400 message and both kinds of 401
- [ ] 2.2 Add `hactl template` with its redaction of output, JSON and errors; verify every scenario of `templates` and "Rendered JSON", and that no render happens when reading states fails
- [ ] 2.3 Write its `--help`; add it to the app help and README, mention its plain text output there, and widen the `timeout` meaning in `src/errors.ts`; verify the help and README tests

## 3. Integration

- [ ] 3.1 Verify `npm run check` passes
- [ ] 3.2 Against a local container instance, verify the output of a rendered string, list and `to_json`, a syntax error, a non-admin token and that a service call from a template is rejected; confirm a test password helper's value does not appear
- [ ] 3.3 Run the `--help` examples against that instance and verify each succeeds

## Workflow follow-up

- Archive the change after review.
