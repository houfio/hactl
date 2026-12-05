# Design

## Context

- `loadSelection` in `src/settings.ts` returns `{ name, source: 'project' | 'global', path }` from the nearest `.hactl.json` or `config.json`. `ctx list`, `ctx use` and every entry read it; `resolveActiveContext` in `src/active.ts` then reads the token from the keychain.
- `tokenState` in `src/entry.ts` maps the keychain to `set`, `missing` or `unknown`, and never fails.
- `openHa` (`src/ws.ts`) and `getConfig` (`src/ha.ts`) take `(context, token)` and build the `unauthorized` hint themselves, always naming `hactl ctx token-set`.
- `runTool` in `src/run.ts` passes the given environment to every child; callers pass `process.env`.
- The `config` spec says today that `HACTL_CONTEXT` is ignored.

## Goals / Non-Goals

**Goals:** a token that only ever reaches the context named next to it; no keychain call when that token applies; one place that decides where a token comes from.

**Non-Goals:** defining a context from the environment (no `HACTL_URL`), reading a token from a file, per-context token variables, a `--context` flag, Windows.

## Decisions

**`HACTL_TOKEN` is bound to `HACTL_CONTEXT`, never to the active context in general.** A file-selected context can change under a process (a `.hactl.json` in another folder, `ctx use` elsewhere), which would send one instance's token to another. Alternatives: apply to whatever is active (rejected for that reason); `HACTL_TOKEN_<NAME>` per context (safe, but awkward names and selection stays file-based).

**`HACTL_CONTEXT` short-circuits the selection.** `loadSelection` checks the variable first and returns `{ name, source: 'env' }` without reading any file, so an invalid `.hactl.json` elsewhere does not break a process that named its context. `Selection.path` becomes optional; the `context_not_found` message uses the path, or `HACTL_CONTEXT`. Empty counts as unset, so CI templates that set a variable to nothing behave as if it were missing.

**One function decides whether `HACTL_TOKEN` applies.** `envToken(env, name)` in `src/active.ts` returns a `Secret` when `HACTL_CONTEXT` equals `name` and `HACTL_TOKEN` is non-empty, else `undefined`. Both `resolveActiveContext` and `tokenState` use it, so the entry can never say `env` for a context the token does not reach. `resolveActiveContext` checks `HACTL_TOKEN` without `HACTL_CONTEXT` first and throws `UsageError`, before loading anything. A silent keychain fallback was rejected because the user would believe the variable is in use. `tokenState` does not throw for it: listing is how the user finds the mistake.

**`ActiveContext` carries the token's source.** It becomes `{ context, token, source: 'env' | 'keychain' }`. `openHa` and `getConfig` take the `ActiveContext` instead of `(context, token)` and build the rejected-token hint from `source` through one helper. Alternatives: a source field on `Secret` (mixes the value with where it came from), catching `UnauthorizedError` in each command (six call sites to keep in sync).

**`tokenState` takes the environment.** `tokenState(keychain, env, name)` returns `env` before touching the keychain, so `ctx list` without a keychain makes no tool call for that context.

**`ctx use` names `HACTL_CONTEXT` in its warning.** The existing check compares the selection after writing with the chosen name; it now also runs for `--project` and words the warning by `source` (`because of HACTL_CONTEXT` or `because of <path>`).

**Strip `HACTL_TOKEN` in `runTool`.** Every child goes through it, so removing the variable there covers `ssh`, the keychain tools and the upgrade check at once. Alternative: a filtered env in `buildProcessContext` (misses `context.env`, which `upgrade` passes).

## Risks / Trade-offs

- [The token is visible to anything that can read the process environment, and may land in shell history or CI logs] → The help says so and recommends the CI's secret store; hactl itself never prints it.
- [A `HACTL_CONTEXT` left in a shell profile overrides every file] → `ctx list` shows `"source": "env"` and `ctx use` warns.
- [Changing `openHa`/`getConfig` signatures touches every command] → Mechanical; the tests already inject both.
