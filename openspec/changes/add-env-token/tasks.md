# Tasks

## 1. Selection

- [ ] 1.1 Make `loadSelection` in `src/settings.ts` return `{ name, source: 'env' }` for a non-empty `HACTL_CONTEXT` without reading any file, with `path` optional on `Selection`; name `HACTL_CONTEXT` in `context_not_found`; verify the `config` scenarios "Environment selects the context", "Empty variable" and "Unknown context from the environment" in `tests/settings.test.ts` and `tests/active.test.ts`, replacing "Environment ignored"
- [ ] 1.2 Show `active` `{ "source": "env" }` without `path` in `src/entry.ts`; make `ctx use` (also with `--project`) warn naming `HACTL_CONTEXT`; verify "Selected by the environment" and both "Overridden by the environment" scenarios in `tests/ctx.test.ts`
- [ ] 1.3 Describe `HACTL_CONTEXT` in `ctx --help` (selection order and the `active` shape) and in `ctx use --help`; verify in `tests/help.test.ts`

## 2. Token

- [ ] 2.1 Add `envToken(env, name)` and the `HACTL_TOKEN`-without-`HACTL_CONTEXT` `usage_error` to `src/active.ts`; return `source` on `ActiveContext`; add `HACTL_TOKEN` to the `token_missing` hint; verify the "Token from the environment" scenarios (except storing) and "Missing token" in `tests/active.test.ts`, including that no keychain call is made
- [ ] 2.2 Make `tokenState` return `env` through `envToken` before the keychain; verify the three "Token state in the entry" scenarios and "Storing a token is unaffected" in `tests/ctx.test.ts`
- [ ] 2.3 Make `openHa` and `getConfig` take an `ActiveContext` and build the rejected-token hint from its `source`; update every caller; verify both "Revoked environment token" and "Environment token rejected" in `tests/ha.test.ts` and `tests/ws.test.ts`, and that the existing hints are unchanged
- [ ] 2.4 Drop `HACTL_TOKEN` from the environment in `runTool`; verify "Child processes do not inherit the token" in `tests/ssh.test.ts` or a `runTool` test
- [ ] 2.5 Verify "Environment token not in output" for `ctx list` and `ctx verify`
- [ ] 2.6 Document `HACTL_TOKEN` in `ctx --help` (binding to `HACTL_CONTEXT`, keychain not used, the `env` token state, exposure in the environment) and in the root help; replace "Tokens live only in the OS keychain"; mention `HACTL_TOKEN` in the `keychain_unavailable` hint; add a headless example to the README; verify the help and README tests

## 3. Integration

- [ ] 3.1 Verify `npm run check` passes
- [ ] 3.2 Against a local container instance, with `PATH` lacking `security`/`secret-tool`, run `ctx list`, `ctx verify`, `get entities` and `logs` with `HACTL_CONTEXT` and `HACTL_TOKEN`; then a revoked token, and `HACTL_TOKEN` alone, and verify the codes and hints

## Workflow follow-up

- Archive the change after review.
