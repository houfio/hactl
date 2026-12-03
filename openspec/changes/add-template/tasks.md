# Tasks

## 1. Redaction

- [ ] 1.1 Add to `src/redact.ts` the collection of secret values from states and their replacement in text and in the strings and numbers of a value; verify the "Secret values in rendered text" scenarios, short values and overlapping values in `tests/redact.test.ts`

## 2. Command

- [ ] 2.1 Make a `render_template` without a reply fail with `timeout` in `src/ws.ts`; verify in `tests/ws.test.ts`
- [ ] 2.2 Add `hactl template` with warnings, errors, the time limit and redaction of results, warnings and errors; verify every scenario of `templates` except input and help, "Rendered structures", and that no render happens when reading states fails
- [ ] 2.3 Add `-` to read the template from standard input; verify both "Template from standard input" scenarios, including that `-` is accepted as an argument
- [ ] 2.4 Write its `--help`; add it to the app help and README, mention its text output there, name it among the commands that only read, and widen the `timeout` meaning in `src/errors.ts`; verify the help and README tests

## 3. Integration

- [ ] 3.1 Verify `npm run check` passes
- [ ] 3.2 Against a local container instance, verify a string, a list, an undefined variable, a syntax error, a template read from a file, a slow template and that a service call from a template is rejected; confirm a test password helper's value does not appear
- [ ] 3.3 Verify that a non-admin token can render
- [ ] 3.4 Run the `--help` examples against that instance and verify each succeeds

## Workflow follow-up

- Archive the change after review.
